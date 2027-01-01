import {
    FEED_PREVIEW_ARTICLE_LIMIT,
    type FeedPreview,
    type FeedPreviewEntries,
} from "../../../shared/feed-preview.js";
import { compareXPostIds } from "../../../shared/x.js";
import { youtubeFeedChannelId } from "../../../shared/youtube.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import type { ParsedArticle, ParsedFeed } from "./publication.js";

function previewEntries(
    articles: ParsedArticle[],
    xMirrors: XMirrors,
): FeedPreviewEntries {
    const samples: FeedPreviewEntries["articles"] = [];
    // The timeline is newest first. Show one opening post per thread,
    // ordered by its latest update, even if a mirror omitted the root.
    let threads: Map<ParsedArticle["xThreadId"], ParsedArticle[]> | undefined;
    for (const latest of articles) {
        let thread: ParsedArticle[] | undefined;
        if (latest.xThreadId) {
            threads ??= Map.groupBy(articles, (post) => post.xThreadId);
            thread = threads.get(latest.xThreadId);
            if (thread?.[0] !== latest) {
                continue;
            }
        }
        const opening =
            thread?.reduce((first, post) =>
                compareXPostIds(first.externalId, post.externalId) < 0
                    ? first
                    : post,
            ) ?? latest;
        samples.push({
            ...xMirrors.articleFields(opening),
            ...(opening.media?.type === "short" && { isShort: true }),
            publishedAt: latest.publishedAt ?? opening.publishedAt,
            ...(opening.xPostKind && { xPostKind: opening.xPostKind }),
            ...(opening.xRepostSortAt && {
                xRepostSortAt: opening.xRepostSortAt,
            }),
            ...(thread && thread.length > 1 && { xThreadSize: thread.length }),
        });
        if (samples.length === FEED_PREVIEW_ARTICLE_LIMIT) {
            break;
        }
    }
    return { totalArticles: articles.length, articles: samples };
}

function preview(
    parsed: ParsedFeed,
    feedUrl: string,
    xMirrors: XMirrors,
): FeedPreview {
    const title = xMirrors.publicLinks(parsed.title);
    const siteUrl = xMirrors.publicLinks(parsed.siteUrl);
    const { articles } = parsed;
    if (youtubeFeedChannelId(feedUrl)) {
        const { video, short } = Object.groupBy(articles, ({ media }) =>
            media?.type === "short" ? "short" : "video",
        );
        return {
            feedUrl,
            title,
            siteUrl,
            ...previewEntries(video ?? [], xMirrors),
            shorts: previewEntries(short ?? [], xMirrors),
        };
    }
    const xUrl = xMirrors.timeline(feedUrl)?.feedUrl;
    if (!xUrl) {
        return {
            feedUrl,
            title,
            siteUrl,
            ...previewEntries(articles, xMirrors),
        };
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
        ...previewEntries(kinds.original ?? [], xMirrors),
        xExtras: {
            replies: previewEntries(kinds.reply ?? [], xMirrors),
            retweets: previewEntries(kinds.repost ?? [], xMirrors),
        },
    };
}

export function publishedPreview(
    url: string,
    parsed: ParsedFeed,
    xMirrors: XMirrors,
) {
    return {
        kind: "published" as const,
        preview: preview(parsed, url, xMirrors),
    };
}
