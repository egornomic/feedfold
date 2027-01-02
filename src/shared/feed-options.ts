export const DUPLICATE_ARTICLE_WINDOW_DAYS = [1, 7, 30] as const;
export type DuplicateArticleWindowDays =
    (typeof DUPLICATE_ARTICLE_WINDOW_DAYS)[number];

export const MAX_WEB_FEED_SELECTOR_LENGTH = 2_000;
export const MAX_FEED_TITLE_LENGTH = 300;
export const MAX_FOLDER_NAME_LENGTH = 200;

export const MAX_FEED_POLL_INTERVAL_MINUTES = 720;
export const FEED_POLL_INTERVAL_MINUTES = [
    5,
    10,
    30,
    180,
    360,
    MAX_FEED_POLL_INTERVAL_MINUTES,
] as const;
export type FeedPollIntervalMinutes =
    (typeof FEED_POLL_INTERVAL_MINUTES)[number];

export const DEFAULT_FEED_POLL_INTERVAL_MINUTES =
    30 satisfies FeedPollIntervalMinutes;
export const WEB_FEED_POLL_INTERVAL_MINUTES =
    180 satisfies FeedPollIntervalMinutes;

export function normalizeFeedPollInterval(
    minutes: number,
): FeedPollIntervalMinutes {
    return (
        FEED_POLL_INTERVAL_MINUTES.find((interval) => interval >= minutes) ??
        MAX_FEED_POLL_INTERVAL_MINUTES
    );
}
