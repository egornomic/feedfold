import type { Feed, FeedSourceKind } from "../../shared/types.js";
import { type VisibleFeedStatus, visibleFeedStatus } from "./feed-status.js";

export interface FeedFilters {
    query: string;
    type: "all" | FeedSourceKind;
    status: "all" | VisibleFeedStatus;
}

export const defaultFilters: FeedFilters = {
    query: "",
    type: "all",
    status: "all",
};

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
