import type { FeedErrorKind } from "../../../../shared/types.js";
import { xPostId } from "../../../../shared/x.js";
import type { XMirrors } from "../../../content/x-mirrors.js";
import type { PublisherClient } from "../../../network/publisher.js";
import { ResponseTooLarge } from "../../../network/response.js";
import { QuotaExceededError } from "../../../quota.js";
import { FeedReadError } from "../error.js";
import { parseAndNormalizeFeed } from "../parser.js";
import { FeedRequestDeferred } from "../polling-policy.js";
import type { DownloadedFeed, ParsedFeed } from "../publication.js";
import {
    postContent,
    xPostKind,
    xPublishedAt,
    youtubeMirrors,
} from "./post.js";

const NOTICE = "RSS contains a notice instead of X posts.";

type PostBodies = Map<string, ReturnType<typeof postContent>>;

function parseTimeline(
    source: string,
    feedUrl: string,
    baseUrl: string,
    responseUrl: string,
    xMirrors: XMirrors,
    bodies: PostBodies,
): ParsedFeed {
    const feed = parseAndNormalizeFeed(source, feedUrl);
    const instanceUrl =
        feed.siteUrl && new URL(feed.siteUrl).host === new URL(baseUrl).host
            ? baseUrl
            : responseUrl || baseUrl;
    const host = new URL(instanceUrl).host;
    feed.title = xMirrors.publicLinks(feed.title, host);
    feed.siteUrl =
        xMirrors.resolve(feed.siteUrl, instanceUrl) ??
        xMirrors.timeline(feedUrl)?.profileUrl ??
        null;

    // The two timelines often repeat the same body. Relative links and
    // mirrored videos depend on the source, so only reuse matching markup.
    const mirrors = youtubeMirrors(feed);
    const context = JSON.stringify([instanceUrl, ...mirrors]);
    function content(html: string) {
        const key = context + html;
        let body = bodies.get(key);
        if (!body) {
            body = postContent(html, instanceUrl, xMirrors, mirrors);
            bodies.set(key, body);
        }
        return body;
    }

    for (const post of feed.articles) {
        // Some mirrors omit the GUID, leaving an instance-specific link.
        post.url = xMirrors.resolve(post.url, instanceUrl);
        const id = xPostId(post.url);
        if (!id) {
            throw new Error(NOTICE);
        }
        post.externalId = id;
        if (post.publishedAt) {
            post.publishedAt = xPublishedAt(id, post.publishedAt);
        }
        const body = post.feedContentHtml
            ? content(post.feedContentHtml)
            : null;
        post.feedContentHtml = body?.feedContentHtml ?? post.feedContentHtml;
        post.xQuotedId = body?.xQuotedId ?? null;
        post.summary = body?.feedContentHtml
            ? body.summary
            : xMirrors.publicLinks(post.summary, host);
        post.xPostKind = xPostKind(
            feedUrl,
            post.url,
            post.title,
            post.feedContentHtml,
        );
        post.title = "";
        post.imageUrl = xMirrors.resolve(post.imageUrl, instanceUrl);
    }
    return feed;
}

export function createTimelineLoader(
    timeoutMs: number,
    publisher: PublisherClient,
    xMirrors: XMirrors,
) {
    const bodies: PostBodies = new Map();
    return (url: string) =>
        fetchTimeline(url, timeoutMs, publisher, xMirrors, bodies);
}

async function fetchTimeline(
    feedUrl: string,
    timeoutMs: number,
    publisher: PublisherClient,
    xMirrors: XMirrors,
    bodies: PostBodies,
): Promise<DownloadedFeed> {
    const failures = new Set<string>();
    let kind: FeedErrorKind = "network";
    let status: number | null = null;
    let deferred: FeedRequestDeferred | null = null;
    for (const baseUrl of xMirrors.urls) {
        const signal = AbortSignal.timeout(timeoutMs);
        status = null;
        kind = "network";
        try {
            const response = await publisher.read(
                xMirrors.rssUrl(feedUrl, baseUrl),
                {
                    accept: "application/rss+xml",
                    signal,
                },
            );
            status = response.status;
            if (!response.ok) {
                kind =
                    response.status === 401 || response.status === 403
                        ? "access_blocked"
                        : "http";
                throw new Error(`HTTP ${response.status}`);
            }
            const { source } = response;
            kind = "parse";
            return {
                ...parseTimeline(
                    source,
                    feedUrl,
                    baseUrl,
                    response.url,
                    xMirrors,
                    bodies,
                ),
                httpStatus: response.status,
                // The merged timeline represents multiple requests and mirrors.
                etag: null,
            };
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            if (error instanceof ResponseTooLarge) {
                kind = "unsupported_content";
                status = error.publisherStatus;
            }
            if (
                error instanceof FeedRequestDeferred &&
                (!deferred || error.until < deferred.until)
            ) {
                deferred = error;
            }
            if (signal.aborted) {
                kind = "timeout";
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
    throw new FeedReadError(
        ["Could not load posts from X.", ...failures, "Try again later."].join(
            " ",
        ),
        kind,
        status,
    );
}
