import type {
    AppSettings,
    ArticleOrdering,
    Feed,
    Folder,
    SortDirection,
} from "./types.js";

type Preferences = Pick<AppSettings, "ordering" | "sortDirection">;
export type FolderOrder = Pick<Folder, "id" | "parentId" | keyof Preferences>;
type FeedOrder = Pick<Feed, "id" | "folderId" | "sortDirection">;

// A stream has one date direction and one pagination boundary. Streams
// take turns inside a group, then groups take turns across the whole queue.
export interface ArticleStream {
    group: number;
    stream: number;
    direction: SortDirection;
    groupDirection: SortDirection;
    bonus: number;
}

export const savedStream: ArticleStream = {
    group: 0,
    stream: 0,
    direction: "newest",
    groupDirection: "newest",
    bonus: 0,
};

const HOUR = 3_600_000;

function freshnessBonus(averageGap: number) {
    if (averageGap >= 28 * 24 * HOUR) {
        return 72 * HOUR;
    }
    if (averageGap >= 7 * 24 * HOUR) {
        return 24 * HOUR;
    }
    if (averageGap >= 24 * HOUR) {
        return 6 * HOUR;
    }
    return 0;
}

type Strategy = (
    feed: FeedOrder,
    folderDirection: SortDirection,
    postingGap: () => number,
) => ArticleStream;
const strategies: Record<ArticleOrdering, Strategy> = {
    chronological(feed, folderDirection) {
        // Preserve the separate turn for a feed with an explicit order.
        const group = feed.sortDirection ? -feed.id : (feed.folderId ?? 0);
        return {
            group,
            stream: group,
            direction: feed.sortDirection ?? folderDirection,
            groupDirection: folderDirection,
            bonus: 0,
        };
    },
    balanced(feed, folderDirection, postingGap) {
        return {
            group: feed.folderId ?? 0,
            stream: -feed.id,
            direction: feed.sortDirection ?? folderDirection,
            groupDirection: folderDirection,
            bonus: freshnessBonus(postingGap()),
        };
    },
};

export function folderPreferences(
    defaults: Preferences,
    folders: readonly FolderOrder[],
) {
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const resolved = new Map<number, Preferences>();
    function preferences(id: number | null): Preferences {
        if (id === null) {
            return defaults;
        }
        const cached = resolved.get(id);
        if (cached) {
            return cached;
        }
        const folder = byId.get(id);
        if (!folder) {
            return defaults;
        }
        const parent = preferences(folder.parentId);
        const result = {
            ordering: folder.ordering ?? parent.ordering,
            sortDirection: folder.sortDirection ?? parent.sortDirection,
        };
        resolved.set(id, result);
        return result;
    }
    return preferences;
}

export function articleOrdering(
    defaults: Preferences,
    folders: readonly FolderOrder[],
) {
    const preferences = folderPreferences(defaults, folders);
    const streams = new Map<number, ArticleStream>();
    return (feed: FeedOrder, postingGap: () => number) => {
        const cached = streams.get(feed.id);
        if (cached) {
            return cached;
        }
        const { ordering, sortDirection } = preferences(feed.folderId);
        const order = strategies[ordering](feed, sortDirection, postingGap);
        streams.set(feed.id, order);
        return order;
    };
}
