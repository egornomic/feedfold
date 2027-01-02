import type Sqlite from "better-sqlite3";
import {
    type FeedPollIntervalMinutes,
    MAX_FEED_POLL_INTERVAL_MINUTES,
} from "../../../shared/feed-options.js";
import {
    averagePostingGap,
    recentPostTimes,
} from "../../../shared/posting-frequency.js";
import { recentSourcePosts } from "../../queries/source-posts.js";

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
const MAX_FAILURE_RETRY_MS = MAX_FEED_POLL_INTERVAL_MINUTES * MINUTE_MS;

export function failureRetryAt(
    intervalMinutes: number,
    outageStartedAt: number,
    failedAt: number,
    firstFailureStatus: number | null,
): number {
    // A brief publisher outage should not cost a slow feed its entire polling interval.
    if (firstFailureStatus === 502 || firstFailureStatus === 503) {
        return failedAt + 5 * MINUTE_MS;
    }
    const interval = intervalMinutes * MINUTE_MS;
    // Waiting about as long as the outage has lasted doubles the gap after every failure.
    const backoff = Math.min(
        Math.max(interval, failedAt - outageStartedAt),
        MAX_FAILURE_RETRY_MS,
    );
    // Jitter keeps sources that failed together, such as one host going down,
    // from retrying together.
    return failedAt + Math.max(interval, backoff * (0.5 + Math.random() / 2));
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
    return MAX_FEED_POLL_INTERVAL_MINUTES;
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
        const quietInterval = intervalForPostingGap(silenceMinutes / 2);
        return quietInterval > currentInterval
            ? quietInterval
            : currentInterval;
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
