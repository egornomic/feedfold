import { JSDOM } from "jsdom";
import { FEED_PREVIEW_ARTICLE_LIMIT } from "../shared/feed-preview.js";
import type {
    FeedDiscoveryResult,
    FeedErrorKind,
    FeedPreview,
} from "../shared/types.js";
import { xFeedUrl } from "../shared/x.js";
import { ApplicationApiError } from "./errors.js";
import type { ParsedArticle, ParsedFeed } from "./features/shared.js";
import { fetchFeed, readFeedResponse, USER_AGENT } from "./feed-http.js";
import { parseAndNormalizeFeed } from "./feed-parser.js";
import { PublicNetworkError } from "./public-network.js";
import {
    parseAndNormalizeTelegramFeed,
    telegramChannelUrls,
} from "./telegram-feed.js";
import { fetchXFeed, XFeedError } from "./x-feed.js";
import { nitterBaseUrls, publicArticle, publicXLinks } from "./x-links.js";

const FEED_ACCEPT =
    "application/atom+xml,application/rss+xml,application/" +
    "feed+json,application/json;q=0.9,application/xml;q=0.8,text/" +
    "xml;q=0.8,text/html;q=0.7,*/*;q=0.5";
const FEED_MIME_TYPES = new Set([
    "application/atom+xml",
    "application/feed+json",
    "application/json",
    "application/rss+xml",
    "application/xml",
    "text/xml",
]);
const COMMON_FEED_PATHS = [
    "/feed",
    "/rss.xml",
    "/feed.xml",
    "/atom.xml",
    "/index.xml",
];

export class FeedDiscoveryError extends Error {
    constructor(
        message: string,
        readonly kind: FeedErrorKind,
    ) {
        super(message);
        this.name = "FeedDiscoveryError";
    }
}

function previewEntries(articles: ParsedArticle[]) {
    const samples = [];
    // The timeline is newest first. Show one opening post per thread,
    // ordered by its latest update, even if a mirror omitted the root.
    const groups = Map.groupBy(articles, (post, i) => post.xThreadId ?? i);
    for (const posts of groups.values()) {
        const opening = posts.at(-1);
        if (!opening) {
            continue;
        }
        const { title, url, author, summary, imageUrl, xPostKind } =
            publicArticle(opening);
        samples.push({
            title,
            url,
            author,
            publishedAt: posts[0]?.publishedAt ?? opening.publishedAt,
            summary,
            imageUrl,
            ...(xPostKind && { xPostKind }),
            ...(opening.xRepostSortAt && {
                xRepostSortAt: opening.xRepostSortAt,
            }),
            ...(posts.length > 1 && { xThreadSize: posts.length }),
        });
        if (samples.length === FEED_PREVIEW_ARTICLE_LIMIT) {
            break;
        }
    }
    return { totalArticles: articles.length, articles: samples };
}

function preview(parsed: ParsedFeed, feedUrl: string): FeedPreview {
    const title = publicXLinks(parsed.title);
    const siteUrl = publicXLinks(parsed.siteUrl);
    const { articles } = parsed;
    const xUrl = xFeedUrl(feedUrl, nitterBaseUrls());
    if (!xUrl) {
        return { feedUrl, title, siteUrl, ...previewEntries(articles) };
    }

    // Send at most one preview page per choice. Toggling a category should
    // never require another trip to the mirrors.
    const kinds = Object.groupBy(articles, ({ xPostKind }) =>
        xPostKind === "reply" || xPostKind === "repost"
            ? xPostKind
            : "original",
    );
    return {
        feedUrl: xUrl,
        title,
        siteUrl,
        ...previewEntries(kinds.original ?? []),
        xExtras: {
            replies: previewEntries(kinds.reply ?? []),
            retweets: previewEntries(kinds.repost ?? []),
        },
    };
}

function parsePreview(source: string, feedUrl: string): FeedPreview | null {
    try {
        return preview(parseAndNormalizeFeed(source, feedUrl), feedUrl);
    } catch {
        return null;
    }
}

function isFeedReference(value: string): boolean {
    return (
        /(^|[^a-z])(rss|atom|feed)([^a-z]|$)/i.test(value) ||
        /\.xml(?:[?#]|$)/i.test(value)
    );
}

function resolvedHttpUrl(value: string, baseUrl: string): string | null {
    try {
        const url = new URL(value, baseUrl);
        return url.protocol === "http:" || url.protocol === "https:"
            ? url.toString()
            : null;
    } catch {
        return null;
    }
}

async function fetchSource(
    url: string,
    signal: AbortSignal,
    required: boolean,
    fetcher: typeof fetchFeed,
    runOutbound: <T>(task: () => Promise<T>) => Promise<T>,
): Promise<{ source: string; url: string; contentType: string | null } | null> {
    let response: Response;
    try {
        response = await runOutbound(() =>
            fetcher(url, {
                headers: { Accept: FEED_ACCEPT, "User-Agent": USER_AGENT },
                redirect: "follow",
                signal,
            }),
        );
    } catch (error) {
        if (signal.aborted) {
            throw new FeedDiscoveryError(
                "This address did not respond in time. Try again.",
                "timeout",
            );
        }
        if (error instanceof PublicNetworkError) {
            if (required) {
                throw new FeedDiscoveryError(error.message, error.kind);
            }
            return null;
        }
        if (required) {
            throw new FeedDiscoveryError(
                "Could not reach this address. Check it, then try again.",
                "network",
            );
        }
        return null;
    }
    if (!response.ok) {
        await response.body?.cancel();
        if (required) {
            const inaccessible =
                response.status === 401 || response.status === 403;
            throw new FeedDiscoveryError(
                inaccessible
                    ? "This page is not public. Use a page that does not require sign-in."
                    : `This address returned HTTP ${response.status}.`,
                inaccessible ? "inaccessible" : "http",
            );
        }
        return null;
    }
    try {
        return {
            source: await readFeedResponse(response),
            url: response.url || url,
            contentType: response.headers.get("content-type"),
        };
    } catch (error) {
        if (
            !required &&
            error instanceof ApplicationApiError &&
            error.code === "unsupported_content"
        ) {
            return null;
        }
        throw error;
    }
}

export async function discoverFeed(
    inputUrl: string,
    timeoutMs = 15_000,
    fetcher: typeof fetchFeed = fetchFeed,
    runOutbound: <T>(task: () => Promise<T>) => Promise<T> = (task) => task(),
    xPreview?: (
        feedUrl: string,
        load: () => Promise<ParsedFeed>,
    ) => Promise<ParsedFeed>,
): Promise<FeedDiscoveryResult> {
    const input = new URL(inputUrl).toString();
    const xUrl = xFeedUrl(input, nitterBaseUrls());
    if (xUrl) {
        try {
            const load = () =>
                fetchXFeed(xUrl, timeoutMs, fetcher, runOutbound);
            const parsed = await (xPreview ? xPreview(xUrl, load) : load());
            return {
                kind: "published",
                preview: preview(parsed, xUrl),
            };
        } catch (error) {
            if (error instanceof XFeedError) {
                throw new FeedDiscoveryError(error.message, error.kind);
            }
            throw error;
        }
    }
    const url = input;
    const telegram = telegramChannelUrls(url);
    const signal = AbortSignal.timeout(timeoutMs);
    const page = await fetchSource(
        telegram?.previewUrl ?? url,
        signal,
        true,
        fetcher,
        runOutbound,
    );
    if (!page) {
        throw new FeedDiscoveryError(
            "Could not load this address. Check it, then try again.",
            "network",
        );
    }
    if (telegram) {
        try {
            return {
                kind: "published",
                preview: preview(
                    parseAndNormalizeTelegramFeed(
                        page.source,
                        telegram.channelUrl,
                    ),
                    telegram.channelUrl,
                ),
            };
        } catch {
            throw new FeedDiscoveryError(
                "Could not read a public Telegram channel at this address.",
                "parse",
            );
        }
    }
    const direct = parsePreview(page.source, page.url);
    if (direct) {
        return { kind: "published", preview: direct };
    }

    const candidates: string[] = [];
    const seen = new Set([new URL(page.url).toString()]);
    const add = (value: string | null): void => {
        if (!value || seen.has(value)) {
            return;
        }
        seen.add(value);
        candidates.push(value);
    };
    const dom = new JSDOM(page.source, { url: page.url });
    try {
        for (const link of dom.window.document.querySelectorAll<HTMLLinkElement>(
            'link[rel~="alternate"][href]',
        )) {
            const [type = ""] = link.type.split(";", 1);
            if (
                !FEED_MIME_TYPES.has(type.trim().toLowerCase()) &&
                !isFeedReference(`${link.title} ${link.href}`)
            ) {
                continue;
            }
            add(resolvedHttpUrl(link.getAttribute("href") ?? "", page.url));
        }
        for (const link of dom.window.document.querySelectorAll<HTMLAnchorElement>(
            "a[href]",
        )) {
            const href = link.getAttribute("href") ?? "";
            if (!isFeedReference(`${link.textContent ?? ""} ${href}`)) {
                continue;
            }
            add(resolvedHttpUrl(href, page.url));
        }
    } finally {
        dom.window.close();
    }
    const pageFeed = new URL(page.url);
    const pagePath = pageFeed.pathname.replace(/\/+$/, "");
    if (pagePath && !pagePath.endsWith(".atom")) {
        pageFeed.pathname = `${pagePath}.atom`;
        pageFeed.hash = "";
        add(pageFeed.href);
    }
    for (const path of COMMON_FEED_PATHS) {
        add(new URL(path, pageFeed.origin).toString());
    }

    for (const candidate of candidates) {
        const result = await fetchSource(
            candidate,
            signal,
            false,
            fetcher,
            runOutbound,
        );
        if (!result) {
            continue;
        }
        const found = parsePreview(result.source, result.url);
        if (found) {
            return { kind: "published", preview: found };
        }
    }

    const contentType = page.contentType
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
    const isHtml =
        contentType === "text/html" ||
        contentType === "application/xhtml+xml" ||
        ((!contentType ||
            contentType === "text/plain" ||
            contentType === "application/octet-stream") &&
            /<!doctype\s+html|<html[\s>]|<body[\s>]/i.test(page.source));
    if (!isHtml) {
        throw new FeedDiscoveryError(
            "This address is not an HTML page, RSS feed, Atom feed, or JSON Feed.",
            "unsupported_content",
        );
    }

    const htmlPage = new JSDOM(page.source, { url: page.url });
    try {
        return {
            kind: "web_page",
            pageUrl: page.url,
            title:
                htmlPage.window.document.title.trim() ||
                new URL(page.url).hostname.replace(/^www\./, "") ||
                page.url,
        };
    } finally {
        htmlPage.window.close();
    }
}
