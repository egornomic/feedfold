import { JSDOM } from "jsdom";
import type { FeedDiscoveryResult } from "../../../shared/feed-preview.js";
import { youtubeFeedChannelId } from "../../../shared/youtube.js";
import { ApplicationApiError } from "../../errors.js";
import { PublicNetworkError } from "../../network/addresses.js";
import { xSubscription } from "../../network/nitter.js";
import type { PublisherClient } from "../../network/publisher.js";
import { ResponseTooLarge } from "../../network/response.js";
import { FeedReadError, feedHttpError } from "./error.js";
import { parseAndNormalizeFeed } from "./parser.js";
import { publishedPreview } from "./preview.js";
import { type DownloadedFeed, feedResponse } from "./publication.js";
import type { FeedService } from "./service.js";
import {
    parseAndNormalizeTelegramFeed,
    telegramChannelUrls,
} from "./telegram/feed.js";
import { fetchXFeed } from "./x/feed.js";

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

function parsePreview(
    page: Awaited<ReturnType<PublisherClient["read"]>>,
): DownloadedFeed | null {
    try {
        return {
            ...parseAndNormalizeFeed(page.source, page.url),
            ...feedResponse(page),
        };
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
    publisher: PublisherClient,
) {
    try {
        const response = await publisher.read(url, {
            accept: FEED_ACCEPT,
            signal,
        });
        if (!response.ok) {
            throw feedHttpError(response.status);
        }
        return response;
    } catch (error) {
        if (
            error instanceof ApplicationApiError ||
            error instanceof FeedReadError
        ) {
            throw error;
        }
        if (signal.aborted) {
            throw new FeedReadError(
                "This address did not respond in time. Try again.",
                "timeout",
            );
        }
        if (error instanceof PublicNetworkError) {
            throw new FeedReadError(error.message, error.kind);
        }
        throw new FeedReadError(
            "Could not reach this address. Check it, then try again.",
            "network",
        );
    }
}

export async function discoverFeed(
    inputUrl: string,
    timeoutMs: number,
    publisher: PublisherClient,
    reader?: { userId: number; feeds: FeedService },
): Promise<FeedDiscoveryResult> {
    async function published(url: string, load: () => Promise<DownloadedFeed>) {
        const parsed = reader
            ? await reader.feeds.previewSubscription(reader.userId, url, load)
            : await load();
        return publishedPreview(url, parsed);
    }

    const input = new URL(inputUrl);
    const xUrl = xSubscription(input)?.feedUrl;
    if (xUrl) {
        return published(xUrl, () => fetchXFeed(xUrl, timeoutMs, publisher));
    }
    const signal = AbortSignal.timeout(timeoutMs);
    const loadSource = (url: string) => fetchSource(url, signal, publisher);

    function channel(url: string) {
        return published(url, async () => {
            const feed = parsePreview(await loadSource(url));
            if (!feed) {
                throw new FeedReadError(
                    "Could not read the YouTube channel feed.",
                    "parse",
                );
            }
            return feed;
        });
    }
    if (youtubeFeedChannelId(input)) {
        return channel(input.href);
    }
    const telegram = telegramChannelUrls(input.href);
    if (telegram) {
        return published(telegram.channelUrl, async () => {
            const page = await loadSource(telegram.previewUrl);
            try {
                return {
                    ...parseAndNormalizeTelegramFeed(
                        page.source,
                        telegram.channelUrl,
                    ),
                    ...feedResponse(page),
                };
            } catch {
                throw new FeedReadError(
                    "Could not read a public Telegram channel at this address.",
                    "parse",
                );
            }
        });
    }
    async function visit(url: string) {
        const stored = reader?.feeds.publishedSnapshot(url);
        if (stored) {
            return publishedPreview(url, stored);
        }
        const page = await loadSource(url);
        const feed = parsePreview(page);
        // Redirects can resolve to a feed another reader already follows.
        return feed ? published(page.url, async () => feed) : page;
    }
    const page = await visit(input.href);
    if ("kind" in page) {
        return page;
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
    const title = dom.window.document.title.trim();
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
        const channelId = youtubeFeedChannelId(candidate);
        try {
            if (channelId) {
                return await channel(candidate);
            }
            const result = await visit(candidate);
            if ("kind" in result) {
                return result;
            }
        } catch (error) {
            // A broken alternate link should not mask the next usable feed.
            if (
                error instanceof FeedReadError &&
                (channelId || error.kind !== "timeout")
            ) {
                continue;
            }
            if (!channelId && error instanceof ResponseTooLarge) {
                continue;
            }
            throw error;
        }
    }

    const contentType = page.headers
        .get("content-type")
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
        throw new FeedReadError(
            "This address is not an HTML page, RSS feed, Atom feed, or JSON Feed.",
            "unsupported_content",
        );
    }

    return {
        kind: "web_page",
        pageUrl: page.url,
        title: title || pageFeed.hostname.replace(/^www\./, "") || page.url,
    };
}
