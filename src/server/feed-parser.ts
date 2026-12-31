import { createHash } from "node:crypto";
import { type AtomFeed, parseFeed } from "feedsmith";
import { DomUtils, parseDocument } from "htmlparser2";
import sanitizeHtml from "sanitize-html";
import { removeMarginToggles } from "./article-html.js";
import { firstSafeImageUrl } from "./article-image.js";
import { youtubeMediaFromUrl } from "./article-media.js";
import type { ParsedArticle, ParsedFeed } from "./features/shared.js";

function url(value: string | undefined, baseUrl: string): string | null {
    return value ? (URL.parse(value, baseUrl)?.href ?? null) : null;
}

function date(value: string): string | null {
    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

export function plainText(value: string | null): string {
    if (!value) {
        return "";
    }
    return sanitizeHtml(
        value
            .replace(/<br\b[^>]*>/gi, "\n")
            .replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n\n"),
        { allowedTags: [], allowedAttributes: {} },
    )

        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&")
        .replace(/\s+/g, " ")
        .trim();
}

export function feedSummary(html: string | null): string {
    return plainText(html && removeMarginToggles(html)).slice(0, 1_000);
}

function fallbackId(parts: Array<string | null>): string {
    return (
        "hash:" +
        `${createHash("sha256").update(parts.filter(Boolean).join("\u0000")).digest("hex")}`
    );
}

function authorNames(authors: { name?: string }[] = []): string | null {
    return (
        authors
            .map((author) => author.name)
            .filter(Boolean)
            .join(", ") || null
    );
}

function preferredAtomLink(
    links: AtomFeed.Link<string | null>[] = [],
    baseUrl: string,
): string | null {
    const preferred =
        links.find(
            (link) => link.rel === "alternate" && !link.type?.includes("xml"),
        ) ??
        links.find((link) => !link.rel || link.rel === "alternate") ??
        links[0];
    return url(preferred?.href, baseUrl);
}

export function parseAndNormalizeFeed(
    source: string,
    feedUrl: string,
): ParsedFeed {
    const { format, feed } = parseFeed(source, { parseDateFn: date });
    if (format === "atom") {
        const title = feed.title?.value ?? feedUrl;
        const siteUrl = preferredAtomLink(feed.links, feedUrl);
        const feedAuthors = authorNames(feed.authors);
        const articles = (feed.entries ?? []).map((entry): ParsedArticle => {
            const itemUrl = preferredAtomLink(entry.links, siteUrl ?? feedUrl);
            const publishedAt = entry.published ?? entry.updated ?? null;
            const mediaGroup = entry.media?.groups?.[0];
            const feedContentHtml =
                entry.content?.value ?? entry.summary?.value ?? null;
            const summaryHtml =
                entry.summary?.value ??
                mediaGroup?.description?.value ??
                feedContentHtml;
            const itemTitle =
                entry.title?.value ?? mediaGroup?.title?.value ?? "";
            const media = youtubeMediaFromUrl(itemUrl, {
                videoId: entry.yt?.videoId ?? null,
                thumbnailUrl: url(
                    mediaGroup?.thumbnails?.[0]?.url,
                    itemUrl ?? siteUrl ?? feedUrl,
                ),
                viewCount: mediaGroup?.community?.statistics?.views ?? null,
            });
            return {
                externalId:
                    entry.id ??
                    itemUrl ??
                    fallbackId([itemTitle, publishedAt, summaryHtml]),
                title: itemTitle,
                url: itemUrl,
                author: authorNames(entry.authors) ?? feedAuthors,
                publishedAt,
                summary: feedSummary(summaryHtml),
                imageUrl:
                    media?.thumbnailUrl ??
                    firstSafeImageUrl(
                        feedContentHtml,
                        itemUrl ?? siteUrl ?? feedUrl,
                    ),
                media,
                feedContentHtml,
            };
        });
        return { title, siteUrl, articles };
    }
    if (format === "json") {
        const title = feed.title ?? feedUrl;
        const siteUrl = url(feed.home_page_url, feedUrl);
        const feedAuthors = authorNames(feed.authors);
        const articles = (feed.items ?? []).map((item): ParsedArticle => {
            const itemUrl =
                url(item.url, siteUrl ?? feedUrl) ??
                url(item.external_url, siteUrl ?? feedUrl);
            const publishedAt =
                item.date_published ?? item.date_modified ?? null;
            const contentText = item.content_text;
            const contentHtml = item.content_html;
            const feedContentHtml =
                contentHtml ??
                (contentText
                    ? `<p>${contentText
                          .replaceAll("&", "&amp;")
                          .replaceAll("<", "&lt;")
                          .replaceAll(">", "&gt;")
                          .replaceAll('"', "&quot;")
                          .replaceAll("'", "&#39;")
                          .replaceAll("\n", "<br>")}</p>`
                    : null);
            const summary = item.summary ?? contentText ?? contentHtml ?? null;
            const itemTitle = item.title ?? "";
            return {
                externalId:
                    item.id ??
                    itemUrl ??
                    fallbackId([itemTitle, publishedAt, summary]),
                title: itemTitle,
                url: itemUrl,
                author: authorNames(item.authors) ?? feedAuthors,
                publishedAt,
                summary: feedSummary(summary),
                imageUrl: firstSafeImageUrl(
                    feedContentHtml,
                    itemUrl ?? siteUrl ?? feedUrl,
                ),
                feedContentHtml,
            };
        });
        return { title, siteUrl, articles };
    }
    const rss = format === "rss" ? feed : undefined;
    // Feedsmith drops single-value skip lists. Read those from the channel.
    if (rss && /<skip(?:Hours|Days)\b/.test(source)) {
        const document = parseDocument(source, { xmlMode: true });
        const root = DomUtils.getElementsByTagName(
            "rss",
            document.children,
            false,
        )[0];
        const channel =
            root &&
            DomUtils.getElementsByTagName("channel", root.children, false)[0];
        if (channel) {
            const values = (container: string, element: string) => {
                const parent = DomUtils.getElementsByTagName(
                    container,
                    channel.children,
                    false,
                )[0];
                return parent
                    ? DomUtils.getElementsByTagName(
                          element,
                          parent.children,
                          false,
                      )
                          .map((node) => DomUtils.textContent(node).trim())
                          .filter(Boolean)
                    : undefined;
            };
            const hours = values("skipHours", "hour");
            const days = values("skipDays", "day");
            if (hours) {
                rss.skipHours ??= hours.map(Number).filter(Number.isFinite);
            }
            if (days) {
                rss.skipDays ??= days;
            }
        }
    }
    const title = feed.title ?? feedUrl;
    const siteUrl = url(feed.link, feedUrl);
    const articles = (feed.items ?? []).map((item): ParsedArticle => {
        const itemUrl = url(item.link, siteUrl ?? feedUrl);
        const description =
            item.description ?? item.dc?.descriptions?.[0] ?? null;
        const feedContentHtml = item.content?.encoded ?? description;
        const summaryHtml = description ?? feedContentHtml;
        const publishedAt =
            ("pubDate" in item ? item.pubDate : null) ??
            item.dc?.dates?.[0] ??
            null;
        const itemTitle = item.title ?? "";
        const author =
            ("authors" in item ? authorNames(item.authors) : null) ??
            item.dc?.creators?.[0] ??
            null;
        return {
            externalId:
                ("guid" in item ? item.guid?.value : null) ??
                ("rdf" in item ? item.rdf?.about : null) ??
                itemUrl ??
                fallbackId([itemTitle, publishedAt, summaryHtml]),
            title: itemTitle,
            url: itemUrl,
            author,
            publishedAt,
            summary: feedSummary(summaryHtml),
            imageUrl: firstSafeImageUrl(
                feedContentHtml,
                itemUrl ?? siteUrl ?? feedUrl,
            ),
            feedContentHtml,
        };
    });
    return {
        title,
        siteUrl,
        articles,
        ...(rss?.ttl !== undefined ? { ttl: rss.ttl } : {}),
        ...(rss?.skipHours ? { skipHours: rss.skipHours } : {}),
        ...(rss?.skipDays ? { skipDays: rss.skipDays } : {}),
    };
}
