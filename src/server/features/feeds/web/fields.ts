import type { WebFeedSelectors } from "../../../../shared/api/web-feeds.js";
import { imageThumbnailUrl } from "../../../content/images.js";
import { escapeHtml, singleLine } from "../../../content/text.js";
import { FeedReadError } from "../error.js";
import type { ParsedArticle } from "../publication.js";

export function invalidSelection() {
    return new FeedReadError(
        "This page has changed, so the saved selection is no longer valid. Edit the page selection to repair the feed.",
        "selection_broken",
    );
}

export function truncated(value: string, limit: number): string {
    return value.length <= limit
        ? value
        : `${value.slice(0, limit - 1).trimEnd()}…`;
}

export function normalizedHttpUrl(
    value: string,
    baseUrl: string,
): string | null {
    try {
        const url = new URL(value, baseUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return null;
        }
        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
}

function imageUrl(element: Element | null, baseUrl: string): string | null {
    if (!element) {
        return null;
    }
    const direct =
        element.getAttribute("src") ??
        element.getAttribute("data-src") ??
        element.getAttribute("data-lazy-src") ??
        element.getAttribute("data-original") ??
        element.getAttribute("content");
    const srcset =
        element.getAttribute("srcset") ?? element.getAttribute("data-srcset");
    return imageThumbnailUrl(
        {
            src: direct ?? undefined,
            srcset: srcset ?? undefined,
            width: element.getAttribute("width") ?? undefined,
            height: element.getAttribute("height") ?? undefined,
        },
        baseUrl,
    );
}

function parsedDate(element: Element | null): string | null {
    if (!element) {
        return null;
    }
    const value = singleLine(
        element.getAttribute("datetime") ??
            element.getAttribute("content") ??
            element.getAttribute("title") ??
            element.textContent,
    );
    if (!value) {
        return null;
    }
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp)
        ? new Date(timestamp).toISOString()
        : null;
}

function selectedElement(
    item: Element,
    selector: string | null,
): Element | null {
    if (!selector) {
        return null;
    }
    if (selector === ":scope") {
        return item;
    }
    try {
        return item.querySelector(selector);
    } catch {
        throw invalidSelection();
    }
}

function fieldSelector(items: Element[], patterns: string[]): string | null {
    let best: { selector: string; matches: number } | null = null;
    for (const selector of patterns) {
        let matches = 0;
        for (const item of items) {
            if (selectedElement(item, selector)) {
                matches += 1;
            }
        }
        if (matches === 0) {
            continue;
        }
        if (!best || matches > best.matches) {
            best = { selector, matches };
        }
        if (matches === items.length) {
            break;
        }
    }
    return best?.selector ?? null;
}

export function selectorsFor(
    items: Element[],
    itemSelector: string,
): WebFeedSelectors | null {
    const itemIsLink = items.every((item) => item.matches("a[href]"));
    const link = itemIsLink
        ? ":scope"
        : fieldSelector(items, [
              'a[itemprop~="url"][href]',
              'a[rel~="bookmark"][href]',
              "h1 a[href], h2 a[href], h3 a[href], h4 a[href]",
              'a[class*="title" i][href], a[class*="headline" i][href]',
              "a[href]",
          ]);
    if (!link) {
        return null;
    }
    const title =
        fieldSelector(items, [
            '[itemprop~="headline"]',
            '[itemprop~="name"]',
            "h1, h2, h3, h4, h5, h6",
            '[class*="headline" i]',
            '[class*="title" i]',
            '[class*="name" i]',
            link,
        ]) ?? link;
    return {
        item: itemSelector,
        title,
        link,
        date: fieldSelector(items, [
            "time[datetime]",
            '[itemprop~="datePublished"]',
            '[itemprop~="dateCreated"]',
            "time",
            '[class*="date" i]',
            '[class*="time" i]',
        ]),
        author: fieldSelector(items, [
            '[itemprop~="author"]',
            '[rel~="author"]',
            '[class*="byline" i]',
            '[class*="author" i]',
        ]),
        summary: fieldSelector(items, [
            '[itemprop~="description"]',
            '[class*="summary" i]',
            '[class*="excerpt" i]',
            '[class*="description" i]',
            "p",
        ]),
        image: fieldSelector(items, [
            '[itemprop~="image"] img',
            'img[itemprop~="image"]',
            "picture img",
            "img",
        ]),
    };
}

function fallbackTitle(url: string): string {
    const parsed = new URL(url);
    const lastSegment = parsed.pathname.split("/").filter(Boolean).at(-1);
    if (!lastSegment) {
        return parsed.hostname;
    }
    try {
        return (
            singleLine(
                decodeURIComponent(lastSegment).replaceAll(/[-_]+/g, " "),
            ) || parsed.hostname
        );
    } catch {
        return (
            singleLine(lastSegment.replaceAll(/[-_]+/g, " ")) || parsed.hostname
        );
    }
}

export type WebFeedEntry = ParsedArticle & { url: string };
export function extractEntries(
    items: Element[],
    pageUrl: string,
    selectors: WebFeedSelectors,
): WebFeedEntry[] {
    const articlesByUrl = new Map<string, WebFeedEntry>();
    for (const item of items) {
        const linkElement = selectedElement(item, selectors.link);
        const titleElement = selectedElement(item, selectors.title);
        const dateElement = selectedElement(item, selectors.date);
        const authorElement = selectedElement(item, selectors.author);
        const summaryElement = selectedElement(item, selectors.summary);
        const imageElement = selectedElement(item, selectors.image);
        const rawLink =
            linkElement?.getAttribute("href") ??
            linkElement?.getAttribute("data-href");
        const url = rawLink ? normalizedHttpUrl(rawLink, pageUrl) : null;
        if (!url) {
            continue;
        }
        const linkText = singleLine(linkElement?.textContent);
        const title = truncated(
            singleLine(titleElement?.textContent) ||
                linkText ||
                fallbackTitle(url),
            500,
        );
        const author =
            truncated(singleLine(authorElement?.textContent), 200) || null;
        const summary = truncated(
            singleLine(summaryElement?.textContent),
            4_000,
        );
        const article: WebFeedEntry = {
            externalId: url,
            title,
            url,
            author,
            publishedAt: parsedDate(dateElement),
            summary,
            imageUrl: imageUrl(imageElement, pageUrl),
            feedContentHtml: summary ? `<p>${escapeHtml(summary)}</p>` : null,
        };
        const existing = articlesByUrl.get(url);
        if (!existing) {
            articlesByUrl.set(url, article);
            continue;
        }
        if (!existing.author && article.author) {
            existing.author = article.author;
        }
        if (!existing.publishedAt && article.publishedAt) {
            existing.publishedAt = article.publishedAt;
        }
        if (!existing.summary && article.summary) {
            existing.summary = article.summary;
            existing.feedContentHtml = article.feedContentHtml;
        }
        if (!existing.imageUrl && article.imageUrl) {
            existing.imageUrl = article.imageUrl;
        }
    }
    return [...articlesByUrl.values()];
}
