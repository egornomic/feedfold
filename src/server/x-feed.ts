import { JSDOM } from "jsdom";
import { extractHttpLinks } from "../shared/article-links.js";
import type { FeedErrorKind } from "../shared/types.js";
import { type XPostKind, xFeedUrl, xPostId } from "../shared/x.js";
import { youtubeVideoId } from "./article-media.js";
import { ApplicationApiError } from "./errors.js";
import { FeedRequestDeferred } from "./features/feeds/polling-policy.js";
import type { ParsedFeed } from "./features/shared.js";
import { fetchFeed, readFeedResponse, USER_AGENT } from "./feed-http.js";
import { feedSummary, parseAndNormalizeFeed } from "./feed-parser.js";
import { QuotaExceededError } from "./quota.js";

const DEFAULT_NITTER_BASE_URLS: [string, ...string[]] = [
    "https://nitter.netbub.com",
    "https://shitter.privacy2026.st",
    "https://xcopy.uk",
];

export function nitterBaseUrls(
    value = process.env.NITTER_BASE_URLS,
): [string, ...string[]] {
    if (!value?.trim()) {
        return [...DEFAULT_NITTER_BASE_URLS];
    }
    return [
        ...new Set(
            value.split(",").map((entry) => {
                const message =
                    "NITTER_BASE_URLS must contain comma-separated " +
                    "HTTP(S) origins without paths or credentials.";
                if (!URL.canParse(entry.trim())) {
                    throw new Error(message);
                }
                const url = new URL(entry.trim());
                if (
                    !["http:", "https:"].includes(url.protocol) ||
                    url.username ||
                    url.password ||
                    url.pathname !== "/" ||
                    url.search ||
                    url.hash
                ) {
                    throw new Error(message);
                }
                return url.origin;
            }),
        ),
    ] as [string, ...string[]];
}

export function nitterTimelineUrl(feedUrl: string, baseUrl: string): string {
    const url = new URL(feedUrl);
    return new URL(`${url.pathname}${url.search}`, baseUrl).toString();
}

export function xContentUrl(
    value: string | null,
    instanceUrl: string,
): string | null {
    if (!value || !URL.canParse(value, instanceUrl)) {
        return value;
    }
    const url = new URL(value, instanceUrl);
    if (url.host !== new URL(instanceUrl).host) {
        return url.toString();
    }
    if (url.pathname.startsWith("/pic/")) {
        const path = decodeURIComponent(url.pathname.slice("/pic/".length));
        if (
            /^(?:media|card_img|profile_images|(?:amplify|ext_tw|tweet)_video_thumb)\//.test(
                path,
            )
        ) {
            return `https://pbs.twimg.com/${path}${url.search}`;
        }
        if (/^(?:video|pbs)\.twimg\.com\//.test(path)) {
            return `https://${path}${url.search}`;
        }
        return url.toString();
    }
    const canonical = new URL(
        `${url.pathname}${url.search}${url.hash}`,
        "https://x.com",
    );
    return xPostId(canonical.toString()) || xFeedUrl(canonical.toString())
        ? canonical.toString()
        : url.toString();
}

function mirroredVideo(href: string) {
    const url = URL.parse(href);
    if (
        !url ||
        !["http:", "https:"].includes(url.protocol) ||
        youtubeVideoId(url)
    ) {
        return null;
    }
    const shortLink = /^\/[\w-]{11}\/?$/.test(url.pathname);
    if (
        !shortLink &&
        url.pathname !== "/watch" &&
        !/^\/shorts\/[\w-]+\/?$/.test(url.pathname)
    ) {
        return null;
    }

    // A bare path can also name an ordinary page. Only match that exact link.
    const key = shortLink ? url.href : url.origin;
    const original = new URL(
        url.pathname + url.search + url.hash,
        shortLink ? "https://youtu.be" : "https://www.youtube.com",
    );
    const id = youtubeVideoId(original);
    return id?.length === 11 ? { id, key, original, mirror: url.host } : null;
}

// A timeline can link to a video mirror in the body while keeping the
// original URL in its title. Match IDs within a post before restoring links
// on that mirror, including links inside quoted posts.
function youtubeMirrors(feed: ParsedFeed): Set<string> {
    const mirrors = new Set<string>();
    for (const { title, feedContentHtml } of feed.articles) {
        const ids = extractHttpLinks(title)
            .map(({ href }) => youtubeVideoId(new URL(href)))
            .filter((id) => id !== null);
        if (!ids.length || !feedContentHtml) {
            continue;
        }
        const body = JSDOM.fragment(feedContentHtml);
        for (const link of body.querySelectorAll("a[href]")) {
            const video = mirroredVideo(link.getAttribute("href") ?? "");
            if (video && ids.includes(video.id)) {
                mirrors.add(video.key);
            }
        }
    }
    return mirrors;
}

export function xContentHtml(
    html: string | null,
    instanceUrl: string,
    mirrors?: ReadonlySet<string>,
): string | null {
    if (!html) {
        return html;
    }
    const dom = new JSDOM(html);
    try {
        for (const element of dom.window.document.querySelectorAll(
            "[href], [src], [poster]",
        )) {
            for (const attribute of ["href", "src", "poster"]) {
                const value = element.getAttribute(attribute);
                if (value) {
                    element.setAttribute(
                        attribute,
                        xContentUrl(value, instanceUrl) ?? value,
                    );
                }
            }
            if (element.tagName !== "A") {
                continue;
            }
            const href = element.getAttribute("href") ?? "";
            const label = element.textContent?.trim() ?? "";
            const video = mirrors?.size ? mirroredVideo(href) : null;
            if (video && mirrors?.has(video.key)) {
                element.setAttribute("href", video.original.href);
                if (
                    !element.childElementCount &&
                    (label.startsWith(`${video.mirror}/`) || label === href)
                ) {
                    element.textContent = label.replace(
                        video.mirror,
                        video.original.host,
                    );
                }
            } else if (
                element.childElementCount === 0 &&
                (xPostId(href) || xFeedUrl(href)) &&
                URL.canParse(label) &&
                xContentUrl(label, label) === href
            ) {
                element.textContent = href;
            }
        }
        return dom.window.document.body.innerHTML;
    } finally {
        dom.window.close();
    }
}

// Nitter uses the original writer's link and publication time for reposts,
// including when that writer is not the account we follow.
export function xPostKind(
    feedUrl: string,
    postUrl: string | null,
    title: string,
): XPostKind {
    const account = new URL(feedUrl).pathname.split("/")[1]?.toLowerCase();
    const author =
        postUrl && new URL(postUrl).pathname.split("/")[1]?.toLowerCase();
    if (author !== account || title.startsWith("RT by @")) {
        return "repost";
    }
    const replyTo = title.match(/^R to @(\w+):/)?.[1];
    if (replyTo) {
        return replyTo.toLowerCase() === account ? "self-reply" : "reply";
    }
    return "post";
}

export function xQuotedId(html: string | null): string | null {
    if (!html?.includes("<blockquote")) {
        return null;
    }
    // A quoted post can contain both ordinary status links and another quote.
    const quote = JSDOM.fragment(html).querySelector("blockquote");
    return xPostId(
        quote
            ?.querySelector(":scope > footer > cite > a[href]")
            ?.getAttribute("href"),
    );
}

export class XFeedError extends Error {
    constructor(
        message: string,
        readonly kind: FeedErrorKind,
        readonly status: number | null,
    ) {
        super(message);
        this.name = "XFeedError";
    }
}

export async function fetchXFeed(
    feedUrl: string,
    timeoutMs = 15_000,
    fetcher: typeof fetchFeed = fetchFeed,
    runOutbound: <T>(task: () => Promise<T>) => Promise<T> = (task) => task(),
    baseUrls = nitterBaseUrls(),
): Promise<ParsedFeed> {
    const failures: string[] = [];
    let kind: FeedErrorKind = "network";
    let status: number | null = null;
    let deferred: FeedRequestDeferred | null = null;
    for (const baseUrl of baseUrls) {
        const signal = AbortSignal.timeout(timeoutMs);
        status = null;
        kind = "network";
        try {
            const response = await runOutbound(() =>
                fetcher(nitterTimelineUrl(feedUrl, baseUrl), {
                    headers: {
                        Accept: "application/rss+xml",
                        "User-Agent": USER_AGENT,
                    },
                    redirect: "follow",
                    signal,
                }),
            );
            status = response.status;
            if (!response.ok) {
                await response.body?.cancel();
                kind =
                    response.status === 401 || response.status === 403
                        ? "access_blocked"
                        : "http";
                throw new Error(`HTTP ${response.status}`);
            }
            const source = await readFeedResponse(response);
            kind = "parse";
            const parsedFeed = parseAndNormalizeFeed(source, feedUrl);
            const instanceUrl =
                parsedFeed.siteUrl &&
                new URL(parsedFeed.siteUrl).host === new URL(baseUrl).host
                    ? baseUrl
                    : response.url || baseUrl;
            const mirrors = youtubeMirrors(parsedFeed);
            return {
                ...parsedFeed,
                siteUrl: xContentUrl(parsedFeed.siteUrl, instanceUrl),
                articles: parsedFeed.articles.map((article) => {
                    // Some mirrors omit the GUID, leaving an instance-specific link.
                    const url = xContentUrl(article.url, instanceUrl);
                    const externalId = xPostId(url);
                    if (!externalId) {
                        throw new Error(
                            "RSS contains a notice instead of X posts",
                        );
                    }
                    const feedContentHtml = xContentHtml(
                        article.feedContentHtml,
                        instanceUrl,
                        mirrors,
                    );
                    return {
                        ...article,
                        externalId,
                        xPostKind: xPostKind(feedUrl, url, article.title),
                        xQuotedId: xQuotedId(feedContentHtml),
                        title: "",
                        url,
                        imageUrl: xContentUrl(article.imageUrl, instanceUrl),
                        summary: feedContentHtml
                            ? feedSummary(feedContentHtml)
                            : article.summary,
                        feedContentHtml,
                    };
                }),
            };
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            if (
                error instanceof ApplicationApiError &&
                error.code === "unsupported_content"
            ) {
                kind = "unsupported_content";
            }
            if (
                error instanceof FeedRequestDeferred &&
                (!deferred || error.until < deferred.until)
            ) {
                deferred = error;
            }
            if (signal.aborted) {
                kind = "timeout";
            }
            failures.push(
                `${new URL(baseUrl).host}: ${
                    signal.aborted
                        ? "timed out"
                        : error instanceof Error
                          ? error.message
                          : String(error)
                }`,
            );
        }
    }
    if (deferred) {
        throw deferred;
    }
    throw new XFeedError(
        `Could not load X RSS from any configured instance. ${failures.join("; ")}`,
        kind,
        status,
    );
}
