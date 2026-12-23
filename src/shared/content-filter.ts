import { DomUtils, parseDocument } from "htmlparser2";
import { normalizeSearchText } from "./article-search.js";
import type { ParagraphCondition } from "./types.js";

type Tag = ReturnType<typeof DomUtils.findAll>[number];

export function contentMatcher(condition: ParagraphCondition) {
    const phrase = normalizeSearchText(condition.pattern);
    const literal = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const word = "[\\p{L}\\p{M}\\p{N}_]";
    const left =
        condition.wholeWords && new RegExp(`^${word}`, "u").test(phrase);
    const right =
        condition.wholeWords && new RegExp(`${word}$`, "u").test(phrase);
    const pattern = new RegExp(
        (left ? `(?<!${word})` : "") + literal + (right ? `(?!${word})` : ""),
        "iu",
    );
    return { pattern, target: condition.target };
}

function text(element: Tag) {
    return normalizeSearchText(DomUtils.getText(element));
}

const heading = /^h[1-6]$/;

// A section can include a heading and an image, but never a second passage.
// Some publishers nest the image and paragraph one level below the heading.
function surroundingSection(paragraph: Tag) {
    let candidate: Tag | null = null;
    let parent = paragraph.parent;
    while (
        parent?.type === "tag" &&
        /^(div|section|aside|header|footer)$/.test(parent.name)
    ) {
        const headings = DomUtils.findAll(
            (tag) => heading.test(tag.name),
            parent,
        );
        const images = DomUtils.findAll((tag) => tag.name === "img", parent);
        if (
            headings.length > 1 ||
            images.length > 1 ||
            DomUtils.existsOne(
                (tag) => /^(video|table|ul|ol|pre|blockquote)$/.test(tag.name),
                parent,
            )
        ) {
            break;
        }
        const title = headings[0] ? text(headings[0]) : "";
        if (
            text(parent).replace(/\s/g, "") !==
            (title + text(paragraph)).replace(/\s/g, "")
        ) {
            break;
        }
        if (
            title ||
            (images.length &&
                !DomUtils.existsOne((tag) => tag.name === "img", paragraph))
        ) {
            candidate = parent;
        }
        parent = parent.parent;
    }
    return candidate;
}

function removeBlock(block: Tag) {
    let parent = block.parent;
    DomUtils.removeElement(block);
    // Drop empty list items and wrappers, but keep siblings with their own media.
    while (
        parent?.type === "tag" &&
        /^(li|ul|ol|div|section|aside|blockquote|figure|header|footer)$/.test(
            parent.name,
        ) &&
        !text(parent) &&
        !DomUtils.existsOne(
            (tag) => /^(img|video|table|hr)$/.test(tag.name),
            parent,
        )
    ) {
        const empty = parent;
        parent = parent.parent;
        DomUtils.removeElement(empty);
    }
}

function excerpt(line: string, pattern: RegExp) {
    const start = Math.max(0, line.search(pattern) - 48);
    const end = start + 180;
    return (
        (start ? "…" : "") +
        line.slice(start, end) +
        (line.length > end ? "…" : "")
    );
}

export function matchContent(
    html: string | null,
    summary: string,
    filters: readonly ReturnType<typeof contentMatcher>[],
) {
    if (!filters.length) {
        return null;
    }
    if (!html) {
        const line = normalizeSearchText(summary);
        const filter = filters.find(
            (f) => f.target === "paragraph" && f.pattern.test(line),
        );
        if (!line || !filter) {
            return null;
        }
        return {
            count: 1,
            sections: 0,
            hasSection: false,
            excerpt: excerpt(line, filter.pattern),
            example: () => ({
                line,
                before: "",
                after: "",
                heading: "",
                image: null,
                section: false,
            }),
            filteredHtml: () => "",
        };
    }

    const root = parseDocument(html);
    const paragraphs = DomUtils.findAll((tag) => tag.name === "p", root);
    const hidden = new Map<Tag, Tag>();
    let sections = 0;
    for (const paragraph of paragraphs) {
        const line = text(paragraph);
        if (!line) {
            continue;
        }
        const section = filters.some(
            (f) => f.target === "section" && f.pattern.test(line),
        )
            ? surroundingSection(paragraph)
            : null;
        if (section) {
            hidden.set(paragraph, section);
            sections++;
        } else if (
            filters.some(
                (f) => f.target === "paragraph" && f.pattern.test(line),
            )
        ) {
            hidden.set(paragraph, paragraph);
        }
    }
    const first = hidden.keys().next().value;
    if (!first) {
        return null;
    }
    function nearby(index: number, step: number) {
        for (let i = index + step; i >= 0 && i < paragraphs.length; i += step) {
            const p = paragraphs[i];
            if (p && !hidden.has(p) && text(p)) {
                return text(p);
            }
        }
        return "";
    }

    // Only the rule editor needs context. Reading and counting matches
    // should not build excerpts for the whole archive.
    return {
        count: hidden.size,
        sections,
        get hasSection() {
            return (
                sections > 0 ||
                Array.from(hidden.keys()).some(surroundingSection)
            );
        },
        get excerpt() {
            const line = text(first);
            const filter = filters.find((f) => f.pattern.test(line));
            return filter ? excerpt(line, filter.pattern) : line;
        },
        example(position: number) {
            const paragraph = Array.from(hidden.keys())[position] ?? first;
            const index = paragraphs.indexOf(paragraph);
            const section = surroundingSection(paragraph);
            const title =
                section &&
                DomUtils.findOne((tag) => heading.test(tag.name), section);
            return {
                line: text(paragraph),
                section: Boolean(section),
                heading: title ? text(title) : "",
                image:
                    DomUtils.findOne(
                        (tag) => tag.name === "img",
                        section ?? paragraph,
                    )?.attribs.src ?? null,
                before: nearby(index, -1),
                after: nearby(index, 1),
            };
        },
        filteredHtml() {
            for (const block of hidden.values()) {
                removeBlock(block);
            }
            return DomUtils.getOuterHTML(root, { encodeEntities: "utf8" });
        },
    };
}
