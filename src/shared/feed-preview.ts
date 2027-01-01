import type { Feed } from "./types.js";
import {
    applyXPostOptions,
    type XPostKind,
    type XPostOptions,
    xTimeline,
} from "./x.js";
import { youtubeFeedChannelId } from "./youtube.js";

export interface FeedEntryDate {
    publishedAt: string | null;
    // Ordering only. The original post keeps its own publication date.
    xRepostSortAt?: string | null;
}

export interface FeedPreviewArticle extends FeedEntryDate {
    isShort?: boolean;
    xPostKind?: XPostKind;
    xThreadSize?: number;
    title: string;
    url: string | null;
    author: string | null;
    summary: string;
    imageUrl: string | null;
}

export interface FeedPreviewEntries {
    totalArticles: number;
    articles: FeedPreviewArticle[];
}

export interface FeedPreview extends FeedPreviewEntries {
    feedUrl: string;
    title: string;
    siteUrl: string | null;
    xExtras?: { replies: FeedPreviewEntries; retweets: FeedPreviewEntries };
    shorts?: FeedPreviewEntries;
}

interface PublishedFeedDiscovery {
    kind: "published";
    preview: FeedPreview;
}

export interface WebPageFeedDiscovery {
    kind: "web_page";
    pageUrl: string;
    title: string;
}

export type FeedDiscoveryResult = PublishedFeedDiscovery | WebPageFeedDiscovery;

export const FEED_PREVIEW_ARTICLE_LIMIT = 3;
export const INITIAL_ARTICLE_LIMIT = 10;

export function byNewestEntry(a: FeedEntryDate, b: FeedEntryDate): number {
    return (b.xRepostSortAt ?? b.publishedAt ?? "").localeCompare(
        a.xRepostSortAt ?? a.publishedAt ?? "",
    );
}

export type FeedChoices = Pick<Feed, "xPosts" | "includeShorts">;

export function publishedFeedChoices(
    feedUrl: string,
    choices: { xPosts?: Partial<XPostOptions>; includeShorts?: boolean },
    previous: FeedChoices = {},
): FeedChoices {
    if (xTimeline(feedUrl)) {
        return { xPosts: applyXPostOptions(previous.xPosts, choices.xPosts) };
    }
    if (youtubeFeedChannelId(feedUrl)) {
        return {
            includeShorts:
                choices.includeShorts ?? previous.includeShorts ?? false,
        };
    }
    return {};
}

export function selectedPreview(
    preview: FeedPreview,
    { xPosts, includeShorts }: FeedChoices,
): FeedPreviewEntries {
    const { xExtras, shorts } = preview;
    const sections: FeedPreviewEntries[] = [preview];
    if (shorts && includeShorts) {
        sections.push(shorts);
    }
    if (xExtras && xPosts?.includeReplies) {
        sections.push(xExtras.replies);
    }
    if (xExtras && xPosts?.includeRetweets) {
        sections.push(xExtras.retweets);
    }
    if (sections.length === 1) {
        return preview;
    }
    return {
        totalArticles: sections.reduce(
            (total, section) => total + section.totalArticles,
            0,
        ),
        articles: sections
            .flatMap((section) => section.articles)
            .sort(byNewestEntry)
            .slice(0, FEED_PREVIEW_ARTICLE_LIMIT),
    };
}

export function sampleEntries(articles: FeedPreviewArticle[]) {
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
