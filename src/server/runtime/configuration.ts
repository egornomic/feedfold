import { DEFAULT_FEED_POLL_INTERVAL_MINUTES } from "../../shared/reading-options.js";
export const RUNTIME_CONFIGURATION = {
    pollIntervalMinutes: DEFAULT_FEED_POLL_INTERVAL_MINUTES,
    feedFetchTimeoutMs: 15_000,
    webFeedLoadTimeoutMs: 30_000,
    articleFetchTimeoutMs: 20_000,
};
