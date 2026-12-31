import { JSDOM } from "jsdom";
import { extractHttpLinks } from "../shared/article-links.js";
import {
    byNewestEntry,
    INITIAL_ARTICLE_LIMIT,
} from "../shared/feed-preview.js";
import type { FeedErrorKind } from "../shared/types.js";
import { type XPostKind, xPostId, xProfileUrl } from "../shared/x.js";
import { firstSafeImageUrl } from "./article-image.js";
import { youtubeVideoId } from "./article-media.js";
import { ApplicationApiError } from "./errors.js";
import { FeedRequestDeferred } from "./features/feeds/polling-policy.js";
import type { ParsedArticle, ParsedFeed } from "./features/shared.js";
import { fetchFeed, readFeedResponse, USER_AGENT } from "./feed-http.js";
import { feedSummary, parseAndNormalizeFeed } from "./feed-parser.js";
import { QuotaExceededError } from "./quota.js";
import {
    nitterBaseUrls,
    publicXLinks,
    RSS_ONLY,
    xContentUrl,
} from "./x-links.js";
import { fetchXThread, xPublishedAt } from "./x-thread.js";

function nitterTimelineUrl(feedUrl: string, baseUrl: string): string {
    const url = new URL(feedUrl);
    return new URL(`${url.pathname}${url.search}`, baseUrl).toString();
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
        }
    }
    return publicXLinks(body.innerHTML, host);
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

const NOTICE = "RSS contains a notice instead of X posts.";

async function fetchTimeline(
    feedUrl: string,
    timeoutMs: number,
    fetcher: typeof fetchFeed,
    baseUrls: string[],
): Promise<ParsedFeed> {
    const failures = new Set<string>();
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
            const host = new URL(instanceUrl).host;
            return {
                ...parsedFeed,
                title: publicXLinks(parsedFeed.title, host),
                siteUrl:
                    xContentUrl(parsedFeed.siteUrl, instanceUrl) ??
                    xProfileUrl(feedUrl),
                articles: parsedFeed.articles.map((article) => {
                    // Some mirrors omit the GUID, leaving an instance-specific link.
                    const url = xContentUrl(article.url, instanceUrl);
                    const externalId = xPostId(url);
                    if (!externalId) {
                        throw new Error(NOTICE);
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
                            : publicXLinks(article.summary, host),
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
            if (kind === "timeout") {
                failures.add("Request timed out.");
            } else if (status && status >= 400) {
                failures.add(`HTTP ${status}.`);
            } else if (error instanceof Error && error.message === NOTICE) {
                failures.add(NOTICE);
            } else if (kind === "parse" || kind === "unsupported_content") {
                failures.add("The response did not contain a valid feed.");
            }
        }
    }
    if (deferred) {
        throw deferred;
    }
    throw new XFeedError(
        ["Could not load posts from X.", ...failures, "Try again later."].join(
            " ",
        ),
        kind,
        status,
    );
}

function newestFirst(left: ParsedArticle, right: ParsedArticle) {
    return (
        byNewestEntry(left, right) ||
        Number(BigInt(right.externalId) - BigInt(left.externalId))
    );
}

// RSS dates the original post, even when it was retweeted years later.
// Use the surrounding posts for order only. Some mirrors return popular
// posts out of order, so ignore a run with reversed dates.
function orderRetweets(articles: ParsedArticle[]) {
    let above: string | null = null;
    const retweets: ParsedArticle[] = [];
    for (const article of articles) {
        if (
            article.xPostKind === "repost" &&
            !bareQuote(article.feedContentHtml)
        ) {
            retweets.push(article);
            continue;
        }
        let below = article.publishedAt;
        if (below && (!above || above > below)) {
            for (const retweet of retweets.reverse()) {
                if (!retweet.publishedAt) {
                    continue;
                }
                // Place it one sort slot after its neighbor. Keep the
                // original publication time for display and copying.
                if (retweet.publishedAt <= below) {
                    retweet.xRepostSortAt = new Date(
                        Date.parse(below) + 1,
                    ).toISOString();
                }
                below = retweet.xRepostSortAt ?? retweet.publishedAt;
            }
        }
        retweets.length = 0;
        above = article.publishedAt;
    }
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
        orderRetweets(feed.articles);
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
