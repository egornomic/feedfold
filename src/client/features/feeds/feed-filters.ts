import type { Feed, FeedSourceKind } from "../../../shared/types.js";

export type FeedTypeFilter = "all" | FeedSourceKind;
export type FeedStatusFilter =
    "all" | "healthy" | "needs_attention" | "paused" | "refreshing";

export type VisibleFeedStatus = Exclude<FeedStatusFilter, "all">;

export const FEED_STATUS_LABELS: Record<VisibleFeedStatus, string> = {
    healthy: "Healthy",
    needs_attention: "Needs attention",
    paused: "Paused",
    refreshing: "Refreshing",
};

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

export function feedStatusLabel(feed: Feed, status: VisibleFeedStatus): string {
    if (status !== "needs_attention") {
        return FEED_STATUS_LABELS[status];
    }
    if (feed.lastErrorKind === "selection_broken") {
        return "Page changed";
    }
    if (feed.lastErrorKind === "javascript_timeout") {
        return "JavaScript timed out";
    }
    if (feed.lastErrorKind === "inaccessible") {
        return "Page inaccessible";
    }
    if (feed.lastErrorKind === "access_blocked") {
        return "Access blocked";
    }
    if (feed.lastErrorKind === "unsupported_content") {
        return "Unsupported page";
    }
    if (feed.lastErrorKind === "timeout") {
        return "Loading timed out";
    }
    if (feed.deliveryError && !feed.lastErrorKind) {
        return "Delivery blocked";
    }
    if (feed.lastHttpStatus) {
        return `HTTP ${feed.lastHttpStatus}`;
    }
    return "Refresh failed";
}

export interface FeedFilters {
    query: string;
    type: FeedTypeFilter;
    status: FeedStatusFilter;
}

export function filterFeeds(
    feeds: Feed[],
    folderLabel: (id: number | null) => string,
    { query, type, status }: FeedFilters,
): Feed[] {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return feeds.filter((feed) => {
        if (
            (type !== "all" && feed.sourceKind !== type) ||
            (status !== "all" && visibleFeedStatus(feed) !== status)
        ) {
            return false;
        }
        if (!normalizedQuery) {
            return true;
        }
        return [
            feed.title,
            feed.feedUrl,
            feed.siteUrl,
            folderLabel(feed.folderId),
        ]
            .filter(Boolean)
            .join(" ")
            .toLocaleLowerCase()
            .includes(normalizedQuery);
    });
}
