import type { Feed, FeedSourceKind, Folder } from "../../../shared/types.js";
import { folderHierarchy } from "./folder-hierarchy.js";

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

export function filterFeeds(
    feeds: Feed[],
    folders: Folder[],
    {
        query,
        type,
        status,
    }: { query: string; type: FeedTypeFilter; status: FeedStatusFilter },
): Feed[] {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const paths = normalizedQuery
        ? new Map(
              folderHierarchy(folders).map(({ folder, path }) => [
                  folder.id,
                  path,
              ]),
          )
        : null;
    return feeds.filter((feed) => {
        if (
            (type !== "all" && feed.sourceKind !== type) ||
            (status !== "all" && visibleFeedStatus(feed) !== status)
        ) {
            return false;
        }
        if (!paths) {
            return true;
        }
        return [
            feed.title,
            feed.feedUrl,
            feed.siteUrl,
            feed.folderId === null ? "Top level" : paths.get(feed.folderId),
        ]
            .filter(Boolean)
            .join(" ")
            .toLocaleLowerCase()
            .includes(normalizedQuery);
    });
}
