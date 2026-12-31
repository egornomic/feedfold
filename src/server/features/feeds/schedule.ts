import type Sqlite from "better-sqlite3";
import {
    averagePostingGap,
    POSTING_GAP_LIMIT,
    recentPostTimes,
} from "../../../shared/posting-frequency.js";
import type { FeedPollIntervalMinutes } from "../../../shared/reading-options.js";

export const WEB_FEED_POLL_INTERVAL_MINUTES = 180;

const MINUTE_MS = 60_000;

export function staggeredPollAt(
    sourceId: number,
    intervalMinutes: number,
    after: number,
): number {
    const interval = intervalMinutes * MINUTE_MS;
    // The persisted source ID gives each source a stable phase, even when its interval changes.
    // A golden-ratio rotation spreads consecutive IDs throughout the interval.
    const offset = Math.floor(((sourceId * 0.6180339887498949) % 1) * interval);
    return (Math.floor((after - offset) / interval) + 1) * interval + offset;
}

// A failing source is never checked less often than the slowest healthy source.
const MAX_FAILURE_RETRY_MS = 720 * MINUTE_MS;

export function failureRetryAt(
    intervalMinutes: number,
    outageStartedAt: number,
    failedAt: number,
    random = Math.random,
): number {
    const interval = intervalMinutes * MINUTE_MS;
    // Waiting about as long as the outage has lasted doubles the gap after every failure.
    const backoff = Math.min(
        Math.max(interval, failedAt - outageStartedAt),
        MAX_FAILURE_RETRY_MS,
    );
    // Jitter keeps sources that failed together, such as one host going down,
    // from retrying together.
    return failedAt + Math.max(interval, backoff * (0.5 + random() / 2));
}

function intervalForPostingGap(gapMinutes: number): FeedPollIntervalMinutes {
    if (gapMinutes < 30) {
        return 5;
    }
    if (gapMinutes < 120) {
        return 10;
    }
    if (gapMinutes < 1_440) {
        return 30;
    }
    if (gapMinutes < 4_320) {
        return 180;
    }
    if (gapMinutes < 10_080) {
        return 360;
    }
    return 720;
}

export function pollIntervalForPosts(
    postedAt: readonly string[],
    currentInterval: FeedPollIntervalMinutes,
    completedAt: string,
): FeedPollIntervalMinutes {
    const completed = Date.parse(completedAt);
    const times = recentPostTimes(postedAt, completedAt);
    const latest = times[0];
    if (latest === undefined) {
        return currentInterval;
    }

    const silenceMinutes = (completed - latest) / MINUTE_MS;
    if (times.length === 1) {
        return Math.max(
            currentInterval,
            intervalForPostingGap(silenceMinutes / 2),
        ) as FeedPollIntervalMinutes;
    }

    const averageGapMinutes = averagePostingGap(times) / MINUTE_MS;
    // Empty checks only slow a feed after silence exceeds twice its usual posting gap.
    return intervalForPostingGap(
        Math.max(averageGapMinutes, silenceMinutes / 2),
    );
}

export function sourcePollInterval(
    database: Sqlite.Database,
    sourceId: number,
    currentInterval: FeedPollIntervalMinutes,
    completedAt: string,
): FeedPollIntervalMinutes {
    const postedAt = recentSourcePosts(database, completedAt)(sourceId);
    return pollIntervalForPosts(postedAt, currentInterval, completedAt);
}

export function recentSourcePosts(
    database: Sqlite.Database,
    completedAt: string,
) {
    const statement = database
        .prepare(
            `SELECT posted_at FROM source_posts
       WHERE source_id = ? AND posted_at <= ?
       ORDER BY posted_at DESC LIMIT ?`,
        )
        .pluck();
    return (sourceId: number) =>
        statement.all(sourceId, completedAt, POSTING_GAP_LIMIT + 1) as string[];
}
