import type { Feed, FeedErrorKind } from "../../shared/types.js";

export const FEED_STATUS_LABELS = {
    healthy: "Healthy",
    needs_attention: "Needs attention",
    paused: "Paused",
    refreshing: "Refreshing",
};

export type VisibleFeedStatus = keyof typeof FEED_STATUS_LABELS;

export function visibleFeedStatus(
    feed: Pick<
        Feed,
        "lastErrorKind" | "deliveryError" | "paused" | "refreshing"
    >,
): VisibleFeedStatus {
    if (feed.lastErrorKind !== null || feed.deliveryError) {
        return "needs_attention";
    }
    if (feed.paused) {
        return "paused";
    }
    if (feed.refreshing) {
        return "refreshing";
    }
    return "healthy";
}

const feedErrors: Record<Exclude<FeedErrorKind, "http">, string> = {
    network: "Refresh failed",
    parse: "Unreadable feed",
    timeout: "Loading timed out",
    inaccessible: "Page inaccessible",
    access_blocked: "Access blocked",
    javascript_timeout: "JavaScript timed out",
    unsupported_content: "Unsupported page",
    selection_broken: "Page changed",
};

export function feedStatusLabel(feed: Feed): string {
    const { lastErrorKind } = feed;
    if (lastErrorKind === "http") {
        return `HTTP ${feed.lastHttpStatus}`;
    }
    if (lastErrorKind) {
        return feedErrors[lastErrorKind];
    }
    if (feed.deliveryError) {
        return "Delivery blocked";
    }
    return FEED_STATUS_LABELS[visibleFeedStatus(feed)];
}
