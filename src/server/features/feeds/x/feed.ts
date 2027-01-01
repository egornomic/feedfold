import {
    byNewestEntry,
    INITIAL_ARTICLE_LIMIT,
} from "../../../../shared/feed-preview.js";
import { compareXPostIds } from "../../../../shared/x.js";
import { firstSafeImageUrl } from "../../../content/images.js";
import type { XMirrors } from "../../../content/x-mirrors.js";
import type { PublisherClient } from "../../../network/publisher.js";
import { QuotaExceededError } from "../../../quota.js";
import type { DownloadedFeed, ParsedArticle } from "../publication.js";
import { bareQuote, postContent } from "./post.js";
import { fetchXThread } from "./thread.js";
import { earlierThreadRoots } from "./thread-roots.js";
import { createTimelineLoader } from "./timeline.js";

function newestFirst(left: ParsedArticle, right: ParsedArticle) {
    return (
        byNewestEntry(left, right) ||
        compareXPostIds(right.externalId, left.externalId)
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

function threadCandidates(posts: Iterable<ParsedArticle>) {
    // A series of self-replies can span hours. Check its last post and
    // quotes with no text first. Nitter drops reply labels on bare quotes.
    const recent = [...posts]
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
    return recent
        .filter(
            (post, index) =>
                post.xPostKind === "repost" ||
                recent[index - 1]?.xPostKind !== "self-reply",
        )
        .sort((a, b) => priority(a) - priority(b));
}

async function completeThreads(
    posts: Map<string, ParsedArticle>,
    account: string,
    xMirrors: XMirrors,
    publisher: PublisherClient,
    timeoutMs: number,
) {
    const baseUrls = xMirrors.threadUrls;
    const candidates = threadCandidates(posts.values());
    const signal = AbortSignal.timeout(Math.min(timeoutMs, 5_000));
    const threads = [];
    // Share one deadline across the timeline, with at most three pages
    // in flight. Cached pages remain usable after the deadline.
    for (let i = 0; i < candidates.length; i += 3) {
        const batch = candidates.slice(i, i + 3);
        const pages = await Promise.all(
            batch.map(({ externalId }) =>
                fetchXThread(account, externalId, baseUrls, publisher, signal),
            ),
        );
        threads.push(...pages);
    }
    const overlaps: [string, string][] = [];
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
                const body = postContent(
                    post.feedContentHtml,
                    thread.instance,
                    xMirrors,
                );
                article = {
                    ...post,
                    ...body,
                    title: "",
                    imageUrl: firstSafeImageUrl(body.feedContentHtml, post.url),
                };
                posts.set(post.externalId, article);
            }
            if (article.xThreadId) {
                overlaps.push([article.xThreadId, first.externalId]);
            }
            article.xThreadId = first.externalId;
        }
    }
    const earlier = earlierThreadRoots(overlaps);
    for (const article of posts.values()) {
        if (article.xThreadId) {
            article.xThreadId =
                earlier.get(article.xThreadId) ?? article.xThreadId;
            article.xPostKind =
                article.externalId === article.xThreadId
                    ? "post"
                    : "self-reply";
        }
    }
}

export async function fetchXFeed(
    feedUrl: string,
    timeoutMs: number,
    publisher: PublisherClient,
    xMirrors: XMirrors,
): Promise<DownloadedFeed> {
    const account = new URL(feedUrl).pathname.match(/^\/(\w+)\/rss$/)?.[1];
    const load = createTimelineLoader(timeoutMs, publisher, xMirrors);
    if (!account) {
        return load(feedUrl);
    }

    // Neither tab is a superset. Read them in sequence to respect Retry-After.
    const posts = new Map<string, ParsedArticle>();
    let primary: DownloadedFeed | undefined;
    let failure: unknown;
    for (const url of [`https://x.com/${account}/with_replies/rss`, feedUrl]) {
        let feed: DownloadedFeed;
        try {
            feed = await load(url);
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            failure ??= error;
            continue;
        }
        primary ??= feed;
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
    if (!primary) {
        throw failure;
    }
    await completeThreads(posts, account, xMirrors, publisher, timeoutMs);
    const articles = [...posts.values()];
    if (articles.every((article) => article.publishedAt)) {
        articles.sort(newestFirst);
    }
    return { ...primary, articles };
}
