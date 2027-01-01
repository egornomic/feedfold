import { singleLine } from "../../../content/text.js";
import { FeedReadError } from "../error.js";
import { querySelection } from "./selection.js";

const MAX_MATCHED_ITEMS = 2_000;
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

export function matchingItems(document: Document, selector: string): Element[] {
    const matches = querySelection(document, selector);
    if (matches.length > MAX_MATCHED_ITEMS) {
        throw new FeedReadError(
            "This selection matches too many page elements. Choose a smaller entry group.",
            "unsupported_content",
        );
    }
    return [...matches].filter((item) => !isExcludedRegion(item));
}

function classSelector(classes: string[]): string {
    return classes.map((name) => `[class~="${cssString(name)}"]`).join("");
}

function elementSegment(element: Element): string {
    const tag = element.tagName.toLowerCase();
    const id = element.getAttribute("id");
    const base = id
        ? `${tag}[id="${cssString(id)}"]`
        : tag + classSelector(stableClasses(element).slice(0, 3));
    const parent = element.parentElement;
    if (!parent) {
        return base;
    }
    const siblings = [...parent.children].filter(
        (peer) => peer.tagName === element.tagName,
    );
    const peers = siblings.filter(
        (peer) => peer !== element && peer.matches(base),
    );
    if (!peers.length) {
        return base;
    }

    // Repeated sections can share the same id. Prefer their label so that
    // changing the order of the sections does not change the subscription.
    const label = element.getAttribute("aria-label");
    if (
        label &&
        peers.every((peer) => peer.getAttribute("aria-label") !== label)
    ) {
        return `${base}[aria-label="${cssString(label)}"]`;
    }
    return `${base}:nth-of-type(${siblings.indexOf(element) + 1})`;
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

function excluded(element: Element): boolean {
    const name = `${element.id} ${element.getAttribute("class") ?? ""}`;
    return (
        element.matches(EXCLUDED_REGION_SELECTOR) ||
        EXCLUDED_REGION_NAME.test(name)
    );
}

function isExcludedRegion(element: Element): boolean {
    for (
        let current: Element | null = element;
        current;
        current = current.parentElement
    ) {
        if (excluded(current)) {
            return true;
        }
    }
    return false;
}

function eligible(element: Element): boolean {
    return (
        REPEATED_ITEM_TAGS.includes(element.tagName.toLowerCase()) &&
        !excluded(element) &&
        (element.matches("a[href]") || !!element.querySelector("a[href]")) &&
        singleLine(element.textContent).length >= 3
    );
}

function itemSelectors(parent: Element) {
    const groups = new Map<string, Element[]>();
    for (const element of parent.children) {
        if (!eligible(element)) {
            continue;
        }
        const tag = element.tagName.toLowerCase();
        // HTML classes cannot contain a space. Periods are valid inside a name.
        const exact = `${tag} ${stableClasses(element).join(" ")}`;
        for (const key of [exact, tag]) {
            const group = groups.get(key);
            if (group) {
                group.push(element);
            } else {
                groups.set(key, [element]);
            }
        }
    }
    const selectors = new Set<string>();
    for (const elements of groups.values()) {
        const [first, ...others] = elements;
        if (!first || !others.length) {
            continue;
        }
        const shared = stableClasses(first).filter((name) =>
            others.every((element) => element.classList.contains(name)),
        );
        selectors.add(
            first.tagName.toLowerCase() + classSelector(shared.slice(0, 4)),
        );
    }
    return selectors;
}

export function* repeatedGroups(document: Document) {
    const parents = document.querySelectorAll("body, body *");
    for (const parent of parents) {
        if (parent.children.length < 2) {
            continue;
        }
        const selectors = itemSelectors(parent);
        if (!selectors.size || isExcludedRegion(parent)) {
            continue;
        }
        const prefix = uniqueSelector(parent, document);
        for (const item of selectors) {
            const selector = `${prefix} > ${item}`;
            try {
                // Use the same selection now and when refreshing the subscription.
                const elements = matchingItems(document, selector);
                yield { parent, selector, elements };
            } catch (error) {
                // An oversized group must not hide smaller lists on the same page.
                if (!(error instanceof FeedReadError)) {
                    throw error;
                }
            }
        }
    }
}
