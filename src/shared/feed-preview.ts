import type {
    Feed,
    FeedEntryDate,
    FeedPreview,
    FeedPreviewEntries,
} from "./types.js";

export const FEED_PREVIEW_ARTICLE_LIMIT = 3;
export const INITIAL_ARTICLE_LIMIT = 10;

export function byNewestEntry(a: FeedEntryDate, b: FeedEntryDate): number {
    return (b.xRepostSortAt ?? b.publishedAt ?? "").localeCompare(
        a.xRepostSortAt ?? a.publishedAt ?? "",
    );
}

export type FeedChoices = Pick<Feed, "xPosts" | "includeShorts">;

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
