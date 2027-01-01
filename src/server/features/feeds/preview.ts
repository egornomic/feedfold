import { FEED_PREVIEW_ARTICLE_LIMIT } from "../../../shared/feed-preview.js";
import type { FeedPreview, FeedPreviewEntries } from "../../../shared/types.js";
import { compareXPostIds } from "../../../shared/x.js";
import { youtubeFeedChannelId } from "../../../shared/youtube.js";
import { publicArticleFields, publicXLinks } from "../../content/x-links.js";
import { xSubscription } from "../../network/nitter.js";
import type { ParsedArticle, ParsedFeed } from "./publication.js";

function previewEntries(articles: ParsedArticle[]): FeedPreviewEntries {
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
            ...publicArticleFields(opening),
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

function preview(parsed: ParsedFeed, feedUrl: string): FeedPreview {
    const title = publicXLinks(parsed.title);
    const siteUrl = publicXLinks(parsed.siteUrl);
    const { articles } = parsed;
    if (youtubeFeedChannelId(feedUrl)) {
        const { video, short } = Object.groupBy(articles, ({ media }) =>
            media?.type === "short" ? "short" : "video",
        );
        return {
            feedUrl,
            title,
            siteUrl,
            ...previewEntries(video ?? []),
            shorts: previewEntries(short ?? []),
        };
    }
    const xUrl = xSubscription(feedUrl)?.feedUrl;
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

export function publishedPreview(url: string, parsed: ParsedFeed) {
    return { kind: "published" as const, preview: preview(parsed, url) };
}
