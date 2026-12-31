import { JSDOM } from "jsdom";
import { extractHttpLinks } from "../shared/article-links.js";
import { INITIAL_ARTICLE_LIMIT } from "../shared/feed-preview.js";
import type { FeedErrorKind } from "../shared/types.js";
import { type XPostKind, xFeedUrl, xPostId } from "../shared/x.js";
import { firstSafeImageUrl } from "./article-image.js";
import { youtubeVideoId } from "./article-media.js";
import { ApplicationApiError } from "./errors.js";
import { FeedRequestDeferred } from "./features/feeds/polling-policy.js";
import type { ParsedArticle, ParsedFeed } from "./features/shared.js";
import { fetchFeed, readFeedResponse, USER_AGENT } from "./feed-http.js";
import { feedSummary, parseAndNormalizeFeed } from "./feed-parser.js";
import { QuotaExceededError } from "./quota.js";
import { fetchXThread, xPublishedAt } from "./x-thread.js";

// These mirrors serve RSS but ask for human verification on status pages.
const RSS_ONLY: [string, ...string[]] = [
    "https://nitter.netbub.com",
    "https://shitter.privacy2026.st",
];
const DEFAULT_NITTER_BASE_URLS: [string, ...string[]] = [
    ...RSS_ONLY,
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
    return xPostId(canonical.href) ||
        xFeedUrl(canonical.href) ||
        /^\/i\/(?:article|broadcasts)\/[\w-]+$/.test(canonical.pathname)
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
    const fragment = JSDOM.fragment(html);
    const host = new URL(instanceUrl).host;
    const body = fragment.ownerDocument.createElement("div");
    body.append(fragment);
    for (const element of body.querySelectorAll("[href], [src], [poster]")) {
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
            !element.childElementCount &&
            href.startsWith("https://x.com/")
        ) {
            if (label.startsWith(`${host}/`)) {
                element.textContent = label.replace(host, "x.com");
            } else if (
                URL.canParse(label) &&
                xContentUrl(label, label) === href
            ) {
                element.textContent = href;
            }
        }
    }
    return body.innerHTML;
}

function bareQuote(html: string | null) {
    return html && /^\s*(?:<hr\s*\/?>\s*)?<blockquote\b/i.test(html);
}

// Nitter uses the original writer's link and publication time for reposts,
// including when that writer is not the account we follow.
export function xPostKind(
    feedUrl: string,
    postUrl: string | null,
    title: string,
    html: string | null = null,
): XPostKind {
    const account = new URL(feedUrl).pathname.split("/")[1]?.toLowerCase();
    const author =
        postUrl && new URL(postUrl).pathname.split("/")[1]?.toLowerCase();
    if (author !== account || /^(?:Pinned: )?RT (?:by )?@\w+:/.test(title)) {
        return "repost";
    }
    const replyTo = title.match(/^R to @(\w+):/)?.[1];
    if (replyTo) {
        return replyTo.toLowerCase() === account ? "self-reply" : "reply";
    }
    // A bare quote has no contribution from the account we follow.
    return bareQuote(html) ? "repost" : "post";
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

async function fetchTimeline(
    feedUrl: string,
    timeoutMs: number,
    fetcher: typeof fetchFeed,
    baseUrls: string[],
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
            const response = await fetcher(
                nitterTimelineUrl(feedUrl, baseUrl),
                {
                    headers: {
                        Accept: "application/rss+xml",
                        "User-Agent": USER_AGENT,
                    },
                    redirect: "follow",
                    signal,
                },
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
                        publishedAt:
                            article.publishedAt &&
                            xPublishedAt(externalId, article.publishedAt),
                        xPostKind: xPostKind(
                            feedUrl,
                            url,
                            article.title,
                            feedContentHtml,
                        ),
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

function newestFirst(left: ParsedArticle, right: ParsedArticle) {
    return (
        (right.publishedAt ?? "").localeCompare(left.publishedAt ?? "") ||
        Number(BigInt(right.externalId) - BigInt(left.externalId))
    );
}

async function completeThreads(
    posts: Map<string, ParsedArticle>,
    account: string,
    baseUrls: string[],
    fetcher: typeof fetchFeed,
    timeoutMs: number,
) {
    // A series of self-replies can span hours. Check its last post and
    // quotes with no text first. Nitter drops reply labels on bare quotes.
    const recent = [...posts.values()]
        .filter(
            (post) =>
                post.publishedAt &&
                (post.xPostKind === "post" ||
                    post.xPostKind === "self-reply" ||
                    (post.xPostKind === "repost" &&
                        bareQuote(post.feedContentHtml))),
        )
        .sort(newestFirst)
        .slice(0, INITIAL_ARTICLE_LIMIT);
    // Check the post at the import cutoff early. A missing reply there
    // can leave the reader with only the opening post.
    const priority = (post: ParsedArticle) =>
        Number(
            post.xPostKind === "post" &&
                post !== recent[INITIAL_ARTICLE_LIMIT - 1],
        );
    const candidates = recent
        .filter(
            (post, index) =>
                post.xPostKind === "repost" ||
                recent[index - 1]?.xPostKind !== "self-reply",
        )
        .sort((a, b) => priority(a) - priority(b));
    const signal = AbortSignal.timeout(Math.min(timeoutMs, 5_000));
    const threads = [];
    // Share one deadline across the timeline, with at most three pages
    // in flight. Cached pages remain usable after the deadline.
    for (let i = 0; i < candidates.length; i += 3) {
        const batch = candidates.slice(i, i + 3);
        const pages = await Promise.all(
            batch.map(({ externalId }) =>
                fetchXThread(account, externalId, baseUrls, fetcher, signal),
            ),
        );
        threads.push(...pages);
    }
    for (const thread of threads) {
        if (thread?.replyId) {
            const reply = posts.get(thread.replyId);
            if (reply) {
                reply.xPostKind = "reply";
            }
            continue;
        }
        const first = thread?.posts[0];
        if (!thread || !first || thread.posts.length < 2) {
            continue;
        }
        for (const post of thread.posts) {
            let article = posts.get(post.externalId);
            if (!article) {
                const feedContentHtml = xContentHtml(
                    post.feedContentHtml,
                    thread.instance,
                );
                article = {
                    ...post,
                    title: "",
                    summary: feedSummary(feedContentHtml),
                    feedContentHtml,
                    imageUrl: firstSafeImageUrl(feedContentHtml, post.url),
                    xQuotedId: xQuotedId(feedContentHtml),
                };
                posts.set(post.externalId, article);
            }
            article.xThreadId = first.externalId;
            article.xPostKind = post === first ? "post" : "self-reply";
        }
    }
}

export async function fetchXFeed(
    feedUrl: string,
    timeoutMs = 15_000,
    fetcher: typeof fetchFeed = fetchFeed,
    runOutbound: <T>(task: () => Promise<T>) => Promise<T> = (task) => task(),
    baseUrls = nitterBaseUrls(),
): Promise<ParsedFeed> {
    const request: typeof fetchFeed = (url, options) =>
        runOutbound(() => fetcher(url, options));
    const account = new URL(feedUrl).pathname.match(/^\/(\w+)\/rss$/)?.[1];
    if (!account) {
        return fetchTimeline(feedUrl, timeoutMs, request, baseUrls);
    }
    // Neither tab is a superset. A mirror may omit self-replies from both,
    // or serve a pinned original only on the standard timeline.
    const feeds: ParsedFeed[] = [];
    let failure: unknown;
    // Finish the first request before the second so we respect Retry-After.
    for (const url of [`https://x.com/${account}/with_replies/rss`, feedUrl]) {
        try {
            feeds.push(await fetchTimeline(url, timeoutMs, request, baseUrls));
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            failure ??= error;
        }
    }
    const primary = feeds[0];
    if (!primary) {
        throw failure;
    }
    const posts = new Map<string, ParsedArticle>();
    for (const feed of feeds) {
        for (const post of feed.articles) {
            const previous = posts.get(post.externalId);
            if (
                !previous ||
                (previous.xPostKind === "post" && post.xPostKind !== "post")
            ) {
                posts.set(post.externalId, post);
            }
        }
    }
    const mirrors = baseUrls.filter((base) => !RSS_ONLY.includes(base));
    await completeThreads(posts, account, mirrors, request, timeoutMs);
    const articles = [...posts.values()];
    if (articles.every((article) => article.publishedAt)) {
        articles.sort(newestFirst);
    }
    return { ...primary, articles };
}
