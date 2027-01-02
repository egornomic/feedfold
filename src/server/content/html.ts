import { JSDOM } from "jsdom";
import { markFootnotes } from "./footnotes.js";
import {
    QUOTE_FIGURE_CLASS,
    sanitizeArticleHtml,
    TABLE_SCROLL_CLASS,
} from "./sanitize.js";
import { plainText, serializeFragment } from "./text.js";
import { XMirrors } from "./x-mirrors.js";

const PROSE_QUOTE_MARKED_CLASS = "article-prose-quote-marked";
const QUOTE_MARK_CLASS = "article-quote-mark";
const SCROLLABLE_TABLE_LABEL = "Scrollable table";
const SOURCE_OPENING_QUOTE_PATTERN = /^\p{Quotation_Mark}/u;

function removeMarginToggles(fragment: DocumentFragment) {
    for (const label of fragment.querySelectorAll("label.margin-toggle")) {
        if (label.textContent.trim() === "⊕") {
            label.remove();
        }
    }
}

export function feedSummary(html: string | null): string {
    if (html?.includes("margin-toggle")) {
        const fragment = JSDOM.fragment(html);
        removeMarginToggles(fragment);
        html = serializeFragment(fragment);
    }
    return plainText(html).slice(0, 1_000);
}

function removeQuoteMarkers(fragment: DocumentFragment) {
    for (const marker of fragment.querySelectorAll(
        `blockquote > span.${QUOTE_MARK_CLASS}:first-child[aria-hidden="true"]`,
    )) {
        if (!marker.childElementCount && marker.textContent === "“") {
            marker.remove();
        }
    }
}

function restoreFormulas(fragment: DocumentFragment) {
    for (const math of fragment.querySelectorAll("math")) {
        const source = math.querySelector(
            'annotation[encoding="application/x-tex"]',
        )?.textContent;
        if (!source) {
            continue;
        }
        const block = math.closest(".katex-display");
        const display = block || math.getAttribute("display") === "block";
        const formula = block ?? math.closest(".katex") ?? math;
        formula.replaceWith(
            fragment.ownerDocument.createTextNode(
                display ? `\\[${source}\\]` : `\\(${source}\\)`,
            ),
        );
    }
}

// Recover notes and equations while the publisher's IDs and classes still exist.
function prepareArticleHtml(html: string, baseUrl?: string): string {
    const hasToggles = html.includes("margin-toggle");
    const hasMarkers = html.includes(QUOTE_MARK_CLASS);
    const hasMath = /<math\b/i.test(html);
    const mayHaveNotes =
        !html.includes("data-reader-note-ref=") && /<a\b[^>]*#/i.test(html);
    const needsFormatting = hasToggles || hasMarkers || hasMath;
    if (!needsFormatting && !mayHaveNotes) {
        return html;
    }
    const fragment = JSDOM.fragment(html);
    if (hasToggles) {
        removeMarginToggles(fragment);
    }
    if (hasMarkers) {
        removeQuoteMarkers(fragment);
    }
    const notes = mayHaveNotes ? markFootnotes(fragment, baseUrl).length : 0;
    if (hasMath || notes) {
        restoreFormulas(fragment);
    }
    return needsFormatting || notes ? serializeFragment(fragment) : html;
}

function formatQuotes(fragment: DocumentFragment) {
    for (const blockquote of fragment.querySelectorAll("blockquote")) {
        const text = blockquote.textContent.trimStart();
        if (text && !SOURCE_OPENING_QUOTE_PATTERN.test(text)) {
            blockquote.classList.add(PROSE_QUOTE_MARKED_CLASS);
            const marker = fragment.ownerDocument.createElement("span");
            marker.className = QUOTE_MARK_CLASS;
            marker.setAttribute("aria-hidden", "true");
            marker.textContent = "“";
            blockquote.prepend(marker);
        }

        const attribution = blockquote.nextElementSibling;
        if (
            attribution?.tagName !== "P" ||
            !/^[—–]\s+/.test(attribution.textContent.trimStart())
        ) {
            continue;
        }

        const figure = fragment.ownerDocument.createElement("figure");
        figure.className = QUOTE_FIGURE_CLASS;
        const caption = fragment.ownerDocument.createElement("figcaption");
        for (const name of ["lang", "dir"]) {
            const value = attribution.getAttribute(name);
            if (value !== null) {
                caption.setAttribute(name, value);
            }
        }
        while (attribution.firstChild) {
            caption.append(attribution.firstChild);
        }
        blockquote.before(figure);
        figure.append(blockquote, caption);
        attribution.remove();
    }
}

function hasProse(node: Node): boolean {
    if (node.nodeType === node.TEXT_NODE) {
        return Boolean(node.nodeValue?.trim());
    }
    if (node.nodeName === "A" || node.nodeName === "PICTURE") {
        return false;
    }
    return [...node.childNodes].some(hasProse);
}

function isDataTable(table: HTMLTableElement): boolean {
    const rows = Array.from(table.rows, (row) => Array.from(row.cells));
    if (!rows.some((row) => row.length > 1)) {
        return false;
    }
    if (
        table.caption ||
        rows.some((row) => row.some((cell) => cell.tagName === "TH"))
    ) {
        return true;
    }

    // Publishers also use tables for columns of links, images and code samples.
    if (rows.length === 1 || table.querySelector("pre, code")) {
        return false;
    }
    const columns = Math.max(...rows.map((row) => row.length));
    for (let column = 0; column < columns; column++) {
        if (rows.every((row) => !row[column]?.textContent.trim())) {
            return false;
        }
    }
    const cells = rows.flat();
    const images = cells.filter(
        (cell) => cell.childElementCount && cell.querySelector("img, picture"),
    );
    return (
        images.length < cells.length / 2 &&
        cells.filter(hasProse).length >= cells.length / 2
    );
}

function formatTables(fragment: DocumentFragment) {
    for (const table of fragment.querySelectorAll("table")) {
        const ancestorTable = table.parentElement?.closest("table");
        if (
            ancestorTable?.parentElement?.classList.contains(
                TABLE_SCROLL_CLASS,
            ) ||
            !isDataTable(table)
        ) {
            continue;
        }

        let wrapper = table.parentElement;
        if (!wrapper?.classList.contains(TABLE_SCROLL_CLASS)) {
            wrapper = fragment.ownerDocument.createElement("div");
            wrapper.className = TABLE_SCROLL_CLASS;
            table.before(wrapper);
            wrapper.append(table);
        }
        wrapper.tabIndex = 0;
        wrapper.setAttribute("role", "region");
        wrapper.setAttribute(
            "aria-label",
            table.caption?.textContent.trim() || SCROLLABLE_TABLE_LABEL,
        );
    }
}

export function cleanArticleHtml(
    html: string,
    baseUrl?: string,
    xMirrors = new XMirrors(),
): string {
    const prepared = prepareArticleHtml(xMirrors.publicLinks(html), baseUrl);
    const sanitized = sanitizeArticleHtml(prepared, baseUrl, xMirrors);
    if (!/<(?:blockquote|table)\b/i.test(sanitized)) {
        return sanitized;
    }

    const fragment = JSDOM.fragment(sanitized);
    formatQuotes(fragment);
    formatTables(fragment);
    return serializeFragment(fragment);
}
