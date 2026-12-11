import { Parser } from "htmlparser2";

export const articleSearchColumns = [
    "title",
    "author",
    "summary",
    "feed_text",
    "content_text",
] as const;

const textBreaks = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "br",
    "dd",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "td",
    "th",
    "tr",
    "ul",
]);
const nonTextTags = new Set(["script", "style", "template"]);

export function normalizeSearchText(text: string): string {
    return text.replace(/\s+/gu, " ").trim();
}

// SQLite LIKE folds ASCII letters and stops at the first NUL.
function foldSearchText(text: string): string {
    return (text.split("\0", 1)[0] ?? "").replace(/[A-Z]/g, (letter) =>
        letter.toLowerCase(),
    );
}

export function articleTextMatcher(search: string) {
    const pattern = foldSearchText(normalizeSearchText(search));
    // A NUL cuts off the trailing wildcard, so the pattern must match a suffix.
    const suffix = search.includes("\0");
    return (text: string) => {
        const value = foldSearchText(text);
        return suffix ? value.endsWith(pattern) : value.includes(pattern);
    };
}

export function articleSearchText(html: string | null): string {
    const text: string[] = [];
    let ignoredDepth = 0;
    const parser = new Parser({
        onopentag(name) {
            if (ignoredDepth || nonTextTags.has(name)) {
                ignoredDepth++;
            } else if (textBreaks.has(name)) {
                text.push(" ");
            }
        },
        ontext(value) {
            if (!ignoredDepth) {
                text.push(value);
            }
        },
        onclosetag(name) {
            if (ignoredDepth) {
                ignoredDepth--;
            } else if (textBreaks.has(name)) {
                text.push(" ");
            }
        },
    });
    parser.end(html ?? "");
    return normalizeSearchText(text.join(""));
}
