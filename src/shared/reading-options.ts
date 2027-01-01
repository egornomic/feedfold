export const ARTICLE_ORDERINGS = ["chronological", "balanced"] as const;
export type ArticleOrdering = (typeof ARTICLE_ORDERINGS)[number];
export const DEFAULT_ARTICLE_ORDERING: ArticleOrdering = "balanced";
export const SORT_DIRECTIONS = ["newest", "oldest"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export const DUPLICATE_ARTICLE_WINDOW_DAYS = [1, 7, 30] as const;
export type DuplicateArticleWindowDays =
    (typeof DUPLICATE_ARTICLE_WINDOW_DAYS)[number];
export const DEFAULT_FEED_POLL_INTERVAL_MINUTES = 30;
export const FEED_POLL_INTERVAL_MINUTES = [5, 10, 30, 180, 360, 720] as const;
export type FeedPollIntervalMinutes =
    (typeof FEED_POLL_INTERVAL_MINUTES)[number];

export function normalizeFeedPollInterval(
    minutes: number,
): FeedPollIntervalMinutes {
    return (
        FEED_POLL_INTERVAL_MINUTES.find((interval) => interval >= minutes) ??
        720
    );
}

export const MARK_READ_BATCH_SIZE = 1_000;
export const MARK_READ_AGE_DAYS = [1, 2, 3, 7, 14] as const;
export type MarkReadAgeDays = (typeof MARK_READ_AGE_DAYS)[number];

export const ARTICLE_SEARCH_MAX_LENGTH = 300;
export const MAX_ARTICLE_PAGE_SIZE = 500;
