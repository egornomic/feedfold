import { DomUtils, parseDocument } from "htmlparser2";
import { normalizeSearchText } from "./article-search.js";
import type { Article, ParagraphCondition } from "./types.js";

type Tag = ReturnType<typeof DomUtils.findAll>[number];

export function escapeSearchPattern(text: string) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function contentMatcher(condition: ParagraphCondition) {
    const phrase = normalizeSearchText(condition.pattern);
    const literal = escapeSearchPattern(phrase);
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

// The editor and reader must put the same adjacent matches behind each fold.
function groupPassages(hidden: Map<Tag, Tag>) {
    const groups: {
        kind: ParagraphCondition["target"];
        blocks: [Tag, ...Tag[]];
        paragraphs: [Tag, ...Tag[]];
    }[] = [];
    for (const [paragraph, block] of hidden) {
        const kind = block === paragraph ? "paragraph" : "section";
        let previous = block.prev;
        while (previous?.type === "text" && !previous.data.trim()) {
            previous = previous.prev;
        }
        const last = groups.at(-1);
        if (last && last.kind === kind && last.blocks.at(-1) === previous) {
            last.blocks.push(block);
            last.paragraphs.push(paragraph);
        } else {
            groups.push({ kind, blocks: [block], paragraphs: [paragraph] });
        }
    }
    return groups;
}

function exampleBlock(paragraph: Tag, position: number) {
    const section = surroundingSection(paragraph);
    const title =
        section && DomUtils.findOne((tag) => heading.test(tag.name), section);
    const image = DomUtils.findOne(
        (tag) => tag.name === "img",
        section ?? paragraph,
    );
    return {
        position,
        line: text(paragraph),
        heading: title ? text(title) : "",
        image: image?.attribs.src ?? null,
        section: Boolean(section),
    };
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
            excerpt: excerpt(line, filter.pattern),
            passages: [
                {
                    before: "",
                    after: "",
                    blocks: [
                        {
                            position: 0,
                            line,
                            heading: "",
                            image: null,
                            section: false,
                        },
                    ],
                },
            ],
            filteredHtml: () => "",
        };
    }

    const root = parseDocument(html);
    // Some feeds put a standalone line of text in a div. Never match a
    // container that also holds other elements, such as the article itself.
    const paragraphs = DomUtils.findAll(
        (tag) =>
            tag.name === "p" ||
            (tag.name === "div" &&
                tag.children.every(
                    (node) => node.type === "text" || node.type === "comment",
                )),
        root,
    );
    const hidden = new Map<Tag, Tag>();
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
        get excerpt() {
            const line = text(first);
            const filter = filters.find((f) => f.pattern.test(line));
            return filter ? excerpt(line, filter.pattern) : line;
        },
        get passages() {
            return groupPassages(hidden).map(({ paragraphs: group }) => ({
                get before() {
                    return nearby(paragraphs.indexOf(group[0]), -1);
                },
                get after() {
                    return nearby(paragraphs.indexOf(group[0]), 1);
                },
                get blocks() {
                    return group.map(exampleBlock);
                },
            }));
        },
        filteredHtml() {
            for (const { kind, blocks } of groupPassages(hidden)) {
                const marker = parseDocument(
                    `<template data-reader-hidden="${kind}"></template>`,
                ).firstChild;
                if (marker?.type === "tag") {
                    DomUtils.replaceElement(blocks[0], marker);
                    for (const block of blocks) {
                        DomUtils.appendChild(marker, block);
                    }
                }
            }
            return DomUtils.getOuterHTML(root, { encodeEntities: "utf8" });
        },
    };
}

// The two views can contain the same paragraphs. Use the more complete match once.
export function matchArticleContent(
    {
        feedContentHtml,
        contentHtml,
        summary,
    }: Pick<Article, "feedContentHtml" | "contentHtml" | "summary">,
    filter: ReturnType<typeof contentMatcher>,
) {
    const feed = matchContent(feedContentHtml, summary, [filter]);
    const full =
        contentHtml && contentHtml !== feedContentHtml
            ? matchContent(contentHtml, "", [filter])
            : null;
    return full && full.count > (feed?.count ?? 0) ? full : feed;
}
