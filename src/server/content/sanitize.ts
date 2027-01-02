import parseSrcset from "parse-srcset";
import sanitizeHtml from "sanitize-html";
import type { XMirrors } from "./x-mirrors.js";
export const TABLE_SCROLL_CLASS = "article-table-scroll";
export const QUOTE_FIGURE_CLASS = "article-quote";

const sanitizeOptions: sanitizeHtml.IOptions = {
    allowedTags: [
        "article",
        "section",
        "header",
        "footer",
        "main",
        "aside",
        "nav",
        "div",
        "span",
        "bdi",
        "p",
        "br",
        "hr",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "blockquote",
        "pre",
        "code",
        "kbd",
        "samp",
        "var",
        "cite",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "s",
        "sub",
        "sup",
        "mark",
        "small",
        "a",
        "ul",
        "ol",
        "li",
        "dl",
        "dt",
        "dd",
        "figure",
        "figcaption",
        "picture",
        "img",
        "video",
        "source",
        "table",
        "thead",
        "tbody",
        "tfoot",
        "tr",
        "th",
        "td",
        "caption",
        "time",
    ],
    allowedAttributes: {
        div: ["class"],
        "*": ["data-reader-note", "lang", "dir"],
        a: [
            "href",
            "title",
            "target",
            "rel",
            "data-reader-note-ref",
            "data-reader-note-back",
        ],
        img: [
            "src",
            "srcset",
            "sizes",
            "alt",
            "title",
            "width",
            "height",
            "loading",
        ],
        video: [
            "src",
            "poster",
            "width",
            "height",
            "controls",
            "autoplay",
            "muted",
            "loop",
            "playsinline",
            "preload",
        ],
        source: ["src", "srcset", "type", "media", "sizes"],
        td: ["colspan", "rowspan"],
        th: ["colspan", "rowspan", "scope"],
        time: ["datetime"],
    },
    allowedClasses: {
        div: [TABLE_SCROLL_CLASS],
        figure: [QUOTE_FIGURE_CLASS],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: {
        img: ["http", "https", "data"],
        video: ["http", "https"],
        source: ["http", "https"],
    },
    allowProtocolRelative: false,
};

function resolveLinks(
    baseUrl: string,
    xMirrors: XMirrors,
): sanitizeHtml.IOptions["transformTags"] {
    function absoluteUrl(value: string): string {
        try {
            return xMirrors.publicLinks(new URL(value, baseUrl).toString());
        } catch {
            return value;
        }
    }

    function absoluteSrcset(value: string): string {
        return parseSrcset(value)
            .map(
                (candidate) =>
                    absoluteUrl(candidate.url) +
                    (candidate.w ? ` ${candidate.w}w` : "") +
                    (candidate.h ? ` ${candidate.h}h` : "") +
                    (candidate.d ? ` ${candidate.d}x` : ""),
            )
            .join(", ");
    }

    const media: sanitizeHtml.Transformer = (tagName, attributes) => {
        const attribs = { ...attributes };
        if (attributes.src) {
            attribs.src = absoluteUrl(attributes.src);
        }
        if (tagName === "video") {
            if (attributes.poster) {
                attribs.poster = absoluteUrl(attributes.poster);
            }
        } else if (attributes.srcset) {
            attribs.srcset = absoluteSrcset(attributes.srcset);
        }
        return { tagName, attribs };
    };
    return {
        img: media,
        source: media,
        video: media,
        a: (tagName, attributes) => ({
            tagName,
            attribs: attributes.href
                ? {
                      ...attributes,
                      href: absoluteUrl(attributes.href),
                      target: "_blank",
                      rel: "noopener noreferrer",
                  }
                : attributes,
        }),
    };
}

export function sanitizeArticleHtml(
    html: string,
    baseUrl: string | undefined,
    xMirrors: XMirrors,
): string {
    return sanitizeHtml(html, {
        ...sanitizeOptions,
        transformTags: baseUrl ? resolveLinks(baseUrl, xMirrors) : undefined,
    }).trim();
}
