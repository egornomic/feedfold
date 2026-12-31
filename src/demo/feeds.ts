import {
    FEED_PREVIEW_ARTICLE_LIMIT,
    type FeedChoices,
} from "../shared/feed-preview.js";
import type { Article, FeedDiscoveryResult } from "../shared/types.js";
import { DEFAULT_X_POSTS, xTimeline } from "../shared/x.js";
import { youtubeFeedChannelId } from "../shared/youtube.js";

export function titleFromUrl(value: string): string {
    try {
        const hostname = new URL(value).hostname.replace(/^www\./, "");
        const [label = ""] = hostname.split(".");
        return label
            .split(/[-_]/)
            .filter(Boolean)
            .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
            .join(" ");
    } catch {
        return "New feed";
    }
}

export function sampleEntries(articles: Article[]) {
    return articles
        .slice(0, FEED_PREVIEW_ARTICLE_LIMIT)
        .map(({ title, url, author, publishedAt, summary, imageUrl }) => ({
            title,
            url,
            author,
            publishedAt,
            summary,
            imageUrl,
        }));
}

export function demoFeedChoices(
    feedUrl: string,
    choices: FeedChoices,
): FeedChoices {
    if (xTimeline(feedUrl)) {
        return { xPosts: { ...(choices.xPosts ?? DEFAULT_X_POSTS) } };
    }
    if (youtubeFeedChannelId(feedUrl)) {
        return { includeShorts: choices.includeShorts ?? false };
    }
    return {};
}

export function discoverDemoFeed(
    url: string,
    articles: Article[],
): FeedDiscoveryResult {
    const timeline = xTimeline(url);
    const entries = sampleEntries(articles);
    const empty = { totalArticles: 0, articles: [] };
    return {
        kind: "published",
        preview: {
            feedUrl: timeline?.feedUrl ?? url,
            title: titleFromUrl(url),
            siteUrl: timeline?.profileUrl ?? url,
            totalArticles: entries.length,
            articles: entries,
            ...(timeline && { xExtras: { replies: empty, retweets: empty } }),
            ...(youtubeFeedChannelId(url) && { shorts: empty }),
        },
    };
}
