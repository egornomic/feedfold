import type { Feed, FeedSourceKind } from "../../../shared/types.js";
import {
    FEED_STATUS_LABELS,
    type VisibleFeedStatus,
    visibleFeedStatus,
} from "../../library/feed-status.js";

export const FEED_STATUSES = Object.keys(
    FEED_STATUS_LABELS,
) as VisibleFeedStatus[];

export interface FeedFilters {
    query: string;
    type: "all" | FeedSourceKind;
    status: "all" | VisibleFeedStatus;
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
