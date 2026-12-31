import type { FeedPreview, FeedPreviewEntries } from "./types.js";
import type { XPostOptions } from "./x.js";

export const FEED_PREVIEW_ARTICLE_LIMIT = 3;
export const INITIAL_ARTICLE_LIMIT = 10;

export function selectedPreview(
    preview: FeedPreview,
    options: XPostOptions,
): FeedPreviewEntries {
    const { xExtras } = preview;
    if (!xExtras) {
        return preview;
    }
    const sections: FeedPreviewEntries[] = [preview];
    if (options.includeReplies) {
        sections.push(xExtras.replies);
    }
    if (options.includeRetweets) {
        sections.push(xExtras.retweets);
    }
    return {
        totalArticles: sections.reduce(
            (total, section) => total + section.totalArticles,
            0,
        ),
        articles: sections
            .flatMap((section) => section.articles)
            .sort((a, b) =>
                (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
            )
            .slice(0, FEED_PREVIEW_ARTICLE_LIMIT),
    };
}
