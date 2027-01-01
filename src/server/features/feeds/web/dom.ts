import { webFeedPreview } from "../../../../shared/feed-preview.js";
import type {
    WebFeedCandidate,
    WebFeedConfig,
    WebFeedSelectors,
} from "../../../../shared/types.js";
import { singleLine } from "../../../content/text.js";
import { FeedReadError } from "../error.js";
import type { WebFeedEntry } from "./fields.js";
import {
    extractEntries,
    invalidSelection,
    normalizedHttpUrl,
    selectorsFor,
    truncated,
} from "./fields.js";
import { webSelectionId } from "./selection.js";

const MAX_MATCHED_ITEMS = 2_000;
const MAX_SUGGESTIONS = 8;
const MAX_SELECTABLE_CANDIDATES = 100;
const MIN_CANDIDATE_SCORE = 28;

export const REPEATED_ITEM_TAGS = [
    "a",
    "article",
    "div",
    "li",
    "section",
    "tr",
];
const HIDDEN_SELECTOR = '[aria-hidden="true"], [hidden]';
export const EXCLUDED_REGION_SELECTOR =
    'nav, header, footer, aside, [role="navigation"], [role="menu"], ' +
    HIDDEN_SELECTOR;
const EXCLUDED_REGION_NAME =
    /(?:^|[-_\s])(header|footer|nav|menu|sidebar)(?:$|[-_\s])/i;
const STATE_CLASS_PATTERN =
    /^(?:active|current|disabled|expanded|focus|focused|hidden|hover|open|selected)$/i;

interface ExtractedWebFeedSelection {
    articles: WebFeedEntry[];
    elements: Element[];
}

export interface RankedWebFeedCandidate {
    candidate: WebFeedCandidate;
    elements: Element[];
    articleUrls: string[];
    linkKey: string;
    score: number;
}

function cssString(value: string): string {
    return value
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("\n", "\\a ")
        .replaceAll("\r", "\\d ")
        .replaceAll("\f", "\\c ");
}

function stableClasses(element: Element): string[] {
    return [...element.classList]
        .filter((name) => name.length <= 80 && !STATE_CLASS_PATTERN.test(name))
        .sort();
}

function matchingItems(document: Document, selector: string): Element[] {
    let matches: NodeListOf<Element>;
    try {
        matches = document.querySelectorAll(selector);
    } catch {
        throw invalidSelection();
    }
    if (matches.length > MAX_MATCHED_ITEMS) {
        throw new FeedReadError(
            "This selection matches too many page elements. Choose a smaller entry group.",
            "unsupported_content",
        );
    }
    return [...matches].filter((item) => !item.closest(HIDDEN_SELECTOR));
}

export function extractWebFeedSelection(
    document: Document,
    pageUrl: string,
    selectors: WebFeedSelectors,
): ExtractedWebFeedSelection {
    const elements = matchingItems(document, selectors.item);
    return { elements, articles: extractEntries(elements, pageUrl, selectors) };
}

function elementSegment(element: Element): string {
    const tag = element.tagName.toLowerCase();
    const id = element.getAttribute("id");
    if (id) {
        return `${tag}[id="${cssString(id)}"]`;
    }
    const classes = stableClasses(element).slice(0, 3);
    const classPart = classes
        .map((name) => `[class~="${cssString(name)}"]`)
        .join("");
    const base = `${tag}${classPart}`;
    const parent = element.parentElement;
    if (!parent) {
        return base;
    }
    const peers = [...parent.children].filter((peer) => {
        if (peer.tagName !== element.tagName) {
            return false;
        }
        return classes.every((name) => peer.classList.contains(name));
    });
    if (peers.length <= 1) {
        return base;
    }
    const sameTag = [...parent.children].filter(
        (peer) => peer.tagName === element.tagName,
    );
    return `${base}:nth-of-type(${sameTag.indexOf(element) + 1})`;
}

function uniqueSelector(element: Element, document: Document): string {
    const id = element.getAttribute("id");
    if (id) {
        const selector = `[id="${cssString(id)}"]`;
        if (document.querySelectorAll(selector).length === 1) {
            return selector;
        }
    }
    const path: string[] = [];
    let current: Element | null = element;
    while (current && current.tagName.toLowerCase() !== "html") {
        path.unshift(elementSegment(current));
        const selector = path.join(" > ");
        if (document.querySelectorAll(selector).length === 1) {
            return selector;
        }
        current = current.parentElement;
    }
    return `html > ${path.join(" > ")}`;
}

function sharedClasses(elements: Element[]): string[] {
    const [first, ...remaining] = elements;
    if (!first) {
        return [];
    }
    const rest = remaining.map((element) => new Set(stableClasses(element)));
    return stableClasses(first).filter((name) =>
        rest.every((classes) => classes.has(name)),
    );
}

function isExcludedRegion(element: Element): boolean {
    let current: Element | null = element;
    while (current) {
        if (current.matches(EXCLUDED_REGION_SELECTOR)) {
            return true;
        }
        const name = `${current.id} ${current.getAttribute("class") ?? ""}`;
        if (EXCLUDED_REGION_NAME.test(name)) {
            return true;
        }
        current = current.parentElement;
    }
    return false;
}

function groupLabel(parent: Element, elements: Element[]): string {
    const explicit = singleLine(parent.getAttribute("aria-label"));
    if (explicit) {
        return truncated(explicit, 80);
    }
    const heading = parent.querySelector(
        ":scope > h1, :scope > h2, :scope > h3",
    );
    if (singleLine(heading?.textContent)) {
        return truncated(singleLine(heading?.textContent), 80);
    }
    let sibling = parent.previousElementSibling;
    while (sibling) {
        if (
            /^H[1-6]$/.test(sibling.tagName) &&
            singleLine(sibling.textContent)
        ) {
            return truncated(singleLine(sibling.textContent), 80);
        }
        if (sibling.tagName.toLowerCase() !== "script") {
            break;
        }
        sibling = sibling.previousElementSibling;
    }
    const words =
        `${parent.className} ${elements[0]?.className ?? ""}`.toLowerCase();
    if (/\bjob|career|position|vacanc/.test(words)) {
        return "Jobs";
    }
    if (/\bproduct|shop|store|catalog/.test(words)) {
        return "Products";
    }
    if (/\brelease|version|changelog/.test(words)) {
        return "Releases";
    }
    if (/\bannounce|notice|update/.test(words)) {
        return "Announcements";
    }
    if (/\barticle|post|story|news|entry/.test(words)) {
        return "Articles";
    }
    return "Repeated page entries";
}

function rankedCandidate(
    document: Document,
    pageUrl: string,
    parent: Element,
    elements: Element[],
    seen: Set<string>,
): RankedWebFeedCandidate | null {
    const tag = elements[0]?.tagName.toLowerCase() ?? "div";
    const classes = sharedClasses(elements).slice(0, 4);
    const classPart = classes
        .map((name) => `[class~="${cssString(name)}"]`)
        .join("");
    const selector = `${uniqueSelector(parent, document)} > ${tag}${classPart}`;
    if (seen.has(selector)) {
        return null;
    }
    seen.add(selector);
    let selectedItems: Element[];
    try {
        selectedItems = matchingItems(document, selector);
    } catch (error) {
        // One oversized group must not hide smaller lists on the same page.
        if (error instanceof FeedReadError) {
            return null;
        }
        throw error;
    }
    const selectors = selectorsFor(selectedItems, selector);
    if (!selectors) {
        return null;
    }
    const extracted = {
        elements: selectedItems,
        articles: extractEntries(selectedItems, pageUrl, selectors),
    };
    if (extracted.articles.length < 2) {
        return null;
    }
    const config: WebFeedConfig = {
        pageUrl,
        selectors,
    };
    const preview = webFeedPreview(extracted.articles);
    const fields = preview.availableFields;
    const first = elements[0];
    const firstTag = first?.tagName.toLowerCase();
    let score = Math.min(elements.length, 30) * 2 + fields.length * 6;
    if (firstTag === "article") {
        score += 45;
    } else if (firstTag === "li") {
        score += 20;
    } else if (firstTag === "tr") {
        score += 12;
    }
    const semantics = `${parent.className} ${first?.className ?? ""}`;
    if (
        /article|post|story|news|job|product|release|result|entry|card/i.test(
            semantics,
        )
    ) {
        score += 24;
    }
    if (
        parent.tagName.toLowerCase() === "body" ||
        parent.tagName.toLowerCase() === "main"
    ) {
        score -= 15;
    }
    if (fields.includes("date")) {
        score += 8;
    }
    if (fields.includes("summary")) {
        score += 5;
    }
    if (fields.includes("image")) {
        score += 4;
    }
    return makeCandidate(
        config,
        groupLabel(parent, elements),
        extracted,
        score,
        preview,
    );
}

function makeCandidate(
    config: WebFeedConfig,
    label: string,
    extracted: ExtractedWebFeedSelection,
    score: number,
    preview = webFeedPreview(extracted.articles),
): RankedWebFeedCandidate {
    const articleUrls = extracted.articles.map((article) => article.url);
    return {
        candidate: {
            id: webSelectionId(JSON.stringify(config)),
            label,
            config,
            ...preview,
        },
        elements: extracted.elements,
        articleUrls,
        linkKey: articleUrls.toSorted().join("\n"),
        score,
    };
}

function candidateFromConfig(
    document: Document,
    pageUrl: string,
    savedConfig: WebFeedConfig,
): RankedWebFeedCandidate | null {
    try {
        const extracted = extractWebFeedSelection(
            document,
            pageUrl,
            savedConfig.selectors,
        );
        if (extracted.articles.length === 0) {
            return null;
        }
        const config: WebFeedConfig = { ...savedConfig, pageUrl };
        return makeCandidate(
            config,
            "Saved selection",
            extracted,
            Number.POSITIVE_INFINITY,
        );
    } catch (error) {
        if (error instanceof FeedReadError) {
            return null;
        }
        throw error;
    }
}

export interface WebFeedDocumentAnalysis {
    candidates: RankedWebFeedCandidate[];
    savedCandidateId: string | null;
}

export function analyzeWebFeedDocument(
    document: Document,
    pageUrl: string,
    savedConfig: WebFeedConfig | null = null,
): WebFeedDocumentAnalysis {
    const found: RankedWebFeedCandidate[] = [];
    const seenSelectors = new Set<string>();
    const parents = document.body
        ? [document.body, ...document.querySelectorAll("body *")]
        : [...document.querySelectorAll("*")];
    for (const parent of parents) {
        if (isExcludedRegion(parent)) {
            continue;
        }
        const eligible = [...parent.children].filter((child) => {
            if (!REPEATED_ITEM_TAGS.includes(child.tagName.toLowerCase())) {
                return false;
            }
            if (isExcludedRegion(child)) {
                return false;
            }
            const link = child.matches("a[href]")
                ? child
                : child.querySelector("a[href]");
            const href = link?.getAttribute("href");
            return Boolean(
                href &&
                    normalizedHttpUrl(href, pageUrl) &&
                    singleLine(child.textContent).length >= 3,
            );
        });
        if (eligible.length < 2) {
            continue;
        }
        const groups = new Map<string, Element[]>();
        for (const element of eligible) {
            const tag = element.tagName.toLowerCase();
            const exactKey = `${tag}|${stableClasses(element).join(".")}`;
            const exact = groups.get(exactKey) ?? [];
            exact.push(element);
            groups.set(exactKey, exact);
            const tagKey = `${tag}|*`;
            const byTag = groups.get(tagKey) ?? [];
            byTag.push(element);
            groups.set(tagKey, byTag);
        }
        for (const elements of groups.values()) {
            if (elements.length < 2) {
                continue;
            }
            const candidate = rankedCandidate(
                document,
                pageUrl,
                parent,
                elements,
                seenSelectors,
            );
            if (candidate) {
                found.push(candidate);
            }
        }
    }
    found.sort(
        (left, right) =>
            right.score - left.score ||
            right.candidate.itemCount - left.candidate.itemCount,
    );
    const unique: RankedWebFeedCandidate[] = [];
    const seenLinks = new Set<string>();
    for (const candidate of found) {
        if (seenLinks.has(candidate.linkKey)) {
            continue;
        }
        seenLinks.add(candidate.linkKey);
        unique.push(candidate);
        if (unique.length === MAX_SELECTABLE_CANDIDATES) {
            break;
        }
    }
    let candidates = unique;
    let savedCandidateId: string | null = null;
    if (savedConfig) {
        const saved = candidateFromConfig(document, pageUrl, savedConfig);
        if (saved) {
            savedCandidateId = saved.candidate.id;
            candidates = [
                saved,
                ...candidates.filter(
                    (candidate) => candidate.linkKey !== saved.linkKey,
                ),
            ];
            candidates = candidates.slice(0, MAX_SELECTABLE_CANDIDATES);
        }
    }
    return { candidates, savedCandidateId };
}

export function suggestedWebFeedCandidateIds(
    candidates: RankedWebFeedCandidate[],
): string[] {
    return candidates
        .filter(({ score }) => score >= MIN_CANDIDATE_SCORE)
        .slice(0, MAX_SUGGESTIONS)
        .map(({ candidate }) => candidate.id);
}
