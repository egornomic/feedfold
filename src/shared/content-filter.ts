import { DomUtils, parseDocument } from "htmlparser2";
import { normalizeSearchText } from "./article-search.js";
import type { ParagraphCondition } from "./rules.js";
import type { Article } from "./types.js";

type Tag = ReturnType<typeof DomUtils.findAll>[number];

export function escapeSearchPattern(text: string) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type ContentMatcher = ReturnType<typeof contentMatcher>;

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
function surroundingSection(paragraph: Tag, line: string) {
    let candidate = null;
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
            (title + line).replace(/\s/g, "")
        ) {
            break;
        }
        if (
            title ||
            (images.length &&
                !DomUtils.existsOne((tag) => tag.name === "img", paragraph))
        ) {
            candidate = { block: parent, heading: title, image: images[0] };
        }
        parent = parent.parent;
    }
    return candidate;
}

interface HiddenBlock {
    paragraph: Tag;
    block: Tag;
    line: string;
    visibleBefore: number;
    section: ReturnType<typeof surroundingSection>;
}

// The editor and reader put the same adjacent matches behind each fold.
function groupPassages(hidden: HiddenBlock[]) {
    const groups: {
        kind: ParagraphCondition["target"];
        items: [HiddenBlock, ...HiddenBlock[]];
    }[] = [];
    for (const item of hidden) {
        const kind = item.section ? "section" : "paragraph";
        let previous = item.block.prev;
        while (previous?.type === "text" && !previous.data.trim()) {
            previous = previous.prev;
        }
        const last = groups.at(-1);
        if (
            last &&
            last.kind === kind &&
            last.items.at(-1)?.block === previous
        ) {
            last.items.push(item);
        } else {
            groups.push({ kind, items: [item] });
        }
    }
    return groups;
}

function exampleBlock(item: HiddenBlock, position: number) {
    // Paragraph rules keep the heading and image visible in the result.
    const context =
        item.section ?? surroundingSection(item.paragraph, item.line);
    const image =
        context?.image ??
        DomUtils.findOne((tag) => tag.name === "img", item.paragraph);
    return {
        position,
        line: item.line,
        heading: context?.heading ?? "",
        image: image?.attribs.src ?? null,
        section: Boolean(context),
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
    filters: readonly ContentMatcher[],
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
    const hidden: HiddenBlock[] = [];
    const visible: string[] = [];
    for (const paragraph of paragraphs) {
        const line = text(paragraph);
        if (!line) {
            continue;
        }
        const section = filters.some(
            (f) => f.target === "section" && f.pattern.test(line),
        )
            ? surroundingSection(paragraph, line)
            : null;
        if (
            section ||
            filters.some(
                (f) => f.target === "paragraph" && f.pattern.test(line),
            )
        ) {
            hidden.push({
                paragraph,
                block: section?.block ?? paragraph,
                section,
                line,
                visibleBefore: visible.length,
            });
        } else {
            visible.push(line);
        }
    }
    const first = hidden[0];
    if (!first) {
        return null;
    }
    // Only the editor needs context. Counting and rendering skip this work.
    return {
        count: hidden.length,
        get excerpt() {
            const filter = filters.find((f) => f.pattern.test(first.line));
            return filter ? excerpt(first.line, filter.pattern) : first.line;
        },
        get passages() {
            return groupPassages(hidden).map(({ items }) => ({
                before: visible[items[0].visibleBefore - 1] ?? "",
                after: visible[items[0].visibleBefore] ?? "",
                blocks: items.map(exampleBlock),
            }));
        },
        filteredHtml() {
            for (const { kind, items } of groupPassages(hidden)) {
                const marker = parseDocument(
                    `<template data-reader-hidden="${kind}"></template>`,
                ).firstChild;
                if (marker?.type === "tag") {
                    DomUtils.replaceElement(items[0].block, marker);
                    for (const { block } of items) {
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
    filter: ContentMatcher,
) {
    const feed = matchContent(feedContentHtml, summary, [filter]);
    const full =
        contentHtml && contentHtml !== feedContentHtml
            ? matchContent(contentHtml, "", [filter])
            : null;
    return full && full.count > (feed?.count ?? 0) ? full : feed;
}
