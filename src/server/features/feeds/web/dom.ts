import {
    type WebFeedCandidate,
    type WebFeedConfig,
    type WebFeedSelectors,
    webFeedPreview,
} from "../../../../shared/api/web-feeds.js";
import { singleLine } from "../../../content/text.js";
import { FeedReadError } from "../error.js";
import {
    extractEntries,
    selectorsFor,
    truncated,
    type WebFeedEntry,
} from "./fields.js";
import { matchingItems, repeatedGroups } from "./items.js";
import { webSelectionId } from "./selection.js";

const MAX_SUGGESTIONS = 8;
const MAX_SELECTABLE_CANDIDATES = 100;
const MIN_CANDIDATE_SCORE = 28;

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

export function extractWebFeedSelection(
    document: Document,
    pageUrl: string,
    selectors: WebFeedSelectors,
): ExtractedWebFeedSelection {
    const elements = matchingItems(document, selectors.item);
    return { elements, articles: extractEntries(elements, pageUrl, selectors) };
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
    pageUrl: string,
    parent: Element,
    selector: string,
    elements: Element[],
): RankedWebFeedCandidate | null {
    const selectors = selectorsFor(elements, selector);
    if (!selectors) {
        return null;
    }
    const extracted = {
        elements,
        articles: extractEntries(elements, pageUrl, selectors),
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

interface WebFeedDocumentAnalysis {
    candidates: RankedWebFeedCandidate[];
    savedCandidateId: string | null;
}

export function analyzeWebFeedDocument(
    document: Document,
    pageUrl: string,
    savedConfig: WebFeedConfig | null = null,
): WebFeedDocumentAnalysis {
    const found: RankedWebFeedCandidate[] = [];
    for (const { parent, selector, elements } of repeatedGroups(document)) {
        const candidate = rankedCandidate(pageUrl, parent, selector, elements);
        if (candidate) {
            found.push(candidate);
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
