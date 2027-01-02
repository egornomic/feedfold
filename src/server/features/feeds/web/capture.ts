import type { Page } from "playwright-core";
import { FeedReadError } from "../error.js";

const MAX_DOCUMENT_BYTES = 5 * 1_024 * 1_024;
const MAX_ELEMENTS = 50_000;
const MAX_INLINE_STYLE_BYTES = 2 * 1_024 * 1_024;
const STYLE_PROPERTIES = [
    "accent-color",
    "align-content",
    "align-items",
    "align-self",
    "aspect-ratio",
    "background-color",
    "border-bottom-color",
    "border-bottom-left-radius",
    "border-bottom-right-radius",
    "border-bottom-style",
    "border-bottom-width",
    "border-left-color",
    "border-left-style",
    "border-left-width",
    "border-right-color",
    "border-right-style",
    "border-right-width",
    "border-top-color",
    "border-top-left-radius",
    "border-top-right-radius",
    "border-top-style",
    "border-top-width",
    "box-shadow",
    "box-sizing",
    "clear",
    "color",
    "column-gap",
    "display",
    "flex-basis",
    "flex-direction",
    "flex-grow",
    "flex-shrink",
    "flex-wrap",
    "float",
    "font-family",
    "font-size",
    "font-style",
    "font-weight",
    "gap",
    "grid-auto-columns",
    "grid-auto-flow",
    "grid-auto-rows",
    "grid-template-columns",
    "grid-template-rows",
    "height",
    "justify-content",
    "justify-items",
    "justify-self",
    "letter-spacing",
    "line-height",
    "list-style-position",
    "list-style-type",
    "margin-bottom",
    "margin-left",
    "margin-right",
    "margin-top",
    "max-height",
    "max-width",
    "min-height",
    "min-width",
    "object-fit",
    "opacity",
    "order",
    "overflow-wrap",
    "overflow-x",
    "overflow-y",
    "padding-bottom",
    "padding-left",
    "padding-right",
    "padding-top",
    "position",
    "row-gap",
    "table-layout",
    "text-align",
    "text-decoration-color",
    "text-decoration-line",
    "text-decoration-style",
    "text-indent",
    "text-overflow",
    "text-transform",
    "transform",
    "transform-origin",
    "vertical-align",
    "visibility",
    "white-space",
    "width",
    "word-break",
    "z-index",
];

interface CaptureOptions {
    maxElements: number;
    styleBudget: number;
    properties: string[];
}

// Chromium evaluates this function in the publisher's page. A detached document
// keeps our copy from starting requests or triggering the publisher's components.
function captureDocument({
    maxElements,
    styleBudget,
    properties,
}: CaptureOptions) {
    const target = document.implementation.createHTMLDocument("");
    const root = target.createElement("div");
    const trees: Array<{
        source: Document | ShadowRoot;
        copy: Element;
    }> = [{ source: document, copy: root }];
    const encoder = new TextEncoder();
    let count = 0;
    let hasShadowText = false;
    for (const { source, copy } of trees) {
        const elements = source.querySelectorAll("*");
        count += elements.length;
        if (count > maxElements) {
            return null;
        }
        if (source instanceof Document) {
            copy.append(target.importNode(source.documentElement, true));
        } else {
            for (const node of source.childNodes) {
                copy.append(target.importNode(node, true));
            }
        }
        // Each tree has the same element order as its copy before its nested
        // shadow roots are inserted. Process each shadow tree exactly once.
        const copies = copy.querySelectorAll("*");
        for (const [index, element] of elements.entries()) {
            const clone = copies.item(index);
            if (element.shadowRoot) {
                const container = target.createElement("div");
                container.setAttribute("data-feedfold-shadow-root", "");
                clone.append(container);
                trees.push({ source: element.shadowRoot, copy: container });
            }
            if (
                !(
                    clone instanceof HTMLElement || clone instanceof SVGElement
                ) ||
                element.matches(
                    "script, noscript, iframe, frame, object, embed, template, style, link",
                )
            ) {
                continue;
            }
            const computed = getComputedStyle(element);
            if (
                computed.display === "none" ||
                computed.visibility === "hidden"
            ) {
                clone.style.display = "none";
                clone.setAttribute("hidden", "");
                continue;
            }
            if (
                !hasShadowText &&
                element.parentNode instanceof ShadowRoot &&
                element instanceof HTMLElement
            ) {
                // biome-ignore lint/performance/useDomNodeTextContent: Only rendered text counts as readable content.
                hasShadowText = !!element.innerText.trim();
            }
            if (styleBudget === 0) {
                continue;
            }
            const cssText = properties
                .map(
                    (property) =>
                        `${property}:${computed.getPropertyValue(property)};`,
                )
                .join("");
            const bytes = encoder.encode(cssText).byteLength;
            if (bytes > styleBudget) {
                styleBudget = 0;
                continue;
            }
            styleBudget -= bytes;
            clone.style.cssText = cssText;
        }
    }
    const doctype = document.doctype
        ? new XMLSerializer().serializeToString(document.doctype)
        : "";
    return { html: doctype + root.innerHTML, hasShadowText };
}

export function checkDocumentSize(bytes: number, status: number) {
    if (bytes > MAX_DOCUMENT_BYTES) {
        throw new FeedReadError(
            "This page is too large to become a reliable web feed. Choose another page.",
            "unsupported_content",
            status,
        );
    }
}

export async function capturePage(page: Page, status: number) {
    const document = await page.evaluate(captureDocument, {
        properties: STYLE_PROPERTIES,
        maxElements: MAX_ELEMENTS,
        styleBudget: MAX_INLINE_STYLE_BYTES,
    });
    if (!document) {
        throw new FeedReadError(
            "This page has too many elements to become a reliable web feed. Choose another page.",
            "unsupported_content",
            status,
        );
    }
    checkDocumentSize(Buffer.byteLength(document.html, "utf8"), status);
    return document;
}
