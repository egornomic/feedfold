import { randomBytes } from "node:crypto";
import { WEB_FEED_MESSAGES } from "../../../../shared/web-feed-messages.js";
import type { RankedWebFeedCandidate } from "./dom.js";
import { installPicker } from "./picker.js";

const inactiveAttributes = new Set([
    "srcdoc",
    "autofocus",
    "nonce",
    "contenteditable",
    "tabindex",
    "formaction",
    "background",
    "ping",
    "xlink:href",
    "href",
    "srcset",
    "data-srcset",
    "data-src",
    "data-lazy-src",
    "data-original",
]);

function disablePage(document: Document) {
    for (const element of document.querySelectorAll(
        "script, noscript, iframe, frame, object, embed, template, " +
            "video, audio, meta[http-equiv], base, link",
    )) {
        element.remove();
    }
    for (const element of document.querySelectorAll("*")) {
        for (const attribute of [...element.attributes]) {
            const name = attribute.name.toLowerCase();
            if (
                name.startsWith("on") ||
                inactiveAttributes.has(name) ||
                (name === "src" && !element.matches("img")) ||
                ((name === "src" || name === "poster") &&
                    !/^(?:data|blob):/i.test(attribute.value))
            ) {
                element.removeAttribute(attribute.name);
            }
        }
        if (element.matches("form")) {
            element.removeAttribute("action");
            element.removeAttribute("method");
        }
        if (element.matches("button, input, select, textarea")) {
            element.setAttribute("disabled", "");
        }
    }
}

export function createWebFeedSnapshot(
    document: Document,
    candidates: RankedWebFeedCandidate[],
    messageToken: string,
): string {
    for (const { candidate, elements } of candidates) {
        for (const element of elements) {
            const ids = new Set(
                (element.getAttribute("data-feedfold-candidates") ?? "").split(
                    /\s+/,
                ),
            );
            ids.delete("");
            ids.add(candidate.id);
            element.setAttribute(
                "data-feedfold-candidates",
                [...ids].join(" "),
            );
        }
    }

    disablePage(document);
    const head = document.head;
    const nonce = randomBytes(18).toString("base64url");
    const csp = document.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    csp.content = [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "connect-src 'none'",
        "media-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
    ].join("; ");
    head.prepend(csp);
    const pickerStyle = document.createElement("style");
    pickerStyle.textContent = `
button[data-feedfold-candidates] {
    all: unset !important;
    --bg: #fcfdf9;
    --text: #19231c;
    --accent: #24633f;
    position: absolute !important;
    inset: 0 !important;
    box-sizing: border-box !important;
    cursor: pointer !important;
    touch-action: pan-x pan-y pinch-zoom;
}
button[data-feedfold-candidates]:focus-visible {
    outline: 3px solid var(--text) !important;
    outline-offset: -3px !important;
    box-shadow: inset 0 0 0 6px var(--bg) !important;
}
button[data-feedfold-highlighted] {
    outline: 3px solid var(--accent) !important;
    outline-offset: 3px !important;
    background-color: rgb(from var(--accent) r g b / 12%) !important;
}
`;
    head.append(pickerStyle);
    const script = document.createElement("script");
    script.setAttribute("nonce", nonce);
    const options = { ...WEB_FEED_MESSAGES, messageToken };
    script.textContent = `(${installPicker.toString()})(${JSON.stringify(options)});`;
    document.body.append(script);
    return `<!doctype html>\n${document.documentElement.outerHTML}`;
}
