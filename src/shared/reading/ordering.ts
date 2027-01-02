import type { ArticleQuery } from "../api/reading-inputs.js";
import type { ArticleOrdering, SortDirection } from "../reading-options.js";
import type { AppSettings, Feed, Folder } from "../types.js";
import type { XPostKind } from "../x.js";

type Preferences = Pick<AppSettings, "ordering" | "sortDirection">;
export type FolderOrder = Pick<Folder, "id" | "parentId" | keyof Preferences>;
type FeedOrder = Pick<Feed, "id" | "folderId" | "sortDirection">;

// Streams take turns inside a folder, then folders take turns across the queue.
interface ArticleStream {
    balanced?: true;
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
    query: ArticleQuery,
) {
    const preferences = folderPreferences(defaults, folders);
    const scope = preferences(query.folderId ?? null);
    // A folder can opt into Balanced without changing a chronological inbox.
    // A single subscription always uses its own folder's preference.
    const balancedScope =
        query.feedId !== undefined || scope.ordering === "balanced";
    const streams = new Map<number, ArticleStream>();
    function orderFeed(feed: FeedOrder, postingGap: () => number) {
        const cached = streams.get(feed.id);
        if (cached) {
            return cached;
        }
        const { ordering, sortDirection } = preferences(feed.folderId);
        const order = strategies[ordering](feed, sortDirection, postingGap);
        if (balancedScope && ordering === "balanced") {
            order.balanced = true;
        }
        streams.set(feed.id, order);
        return order;
    }
    const direction: SortDirection =
        query.state === "saved" ? "newest" : scope.sortDirection;
    return { orderFeed, direction };
}

export interface QueueEntry {
    id: number;
    storyId?: number;
    feedId: number | null;
    sortAt: number;
    order: ArticleStream;
}

function newest(a: QueueEntry, b: QueueEntry) {
    return b.sortAt - a.sortAt || b.id - a.id;
}

function oldest(a: QueueEntry, b: QueueEntry) {
    return -newest(a, b);
}

function priority(a: QueueEntry, b: QueueEntry, direction: SortDirection) {
    const date =
        direction === "oldest" ? a.sortAt - b.sortAt : b.sortAt - a.sortAt;
    return (
        date + b.order.bonus - a.order.bonus ||
        (direction === "oldest" ? oldest : newest)(a, b)
    );
}

// A stream takes one turn per round. Each folder then takes one turn
// across the library. Nothing needs to know where a page will end.
function interleave(streams: QueueEntry[][], direction: SortDirection) {
    if (streams.length === 1) {
        return streams[0] ?? [];
    }
    const result: QueueEntry[] = [];
    let active = streams;
    for (let round = 0; active.length; round++) {
        const turn: QueueEntry[] = [];
        active = active.filter((stream) => {
            const entry = stream[round];
            if (entry) {
                turn.push(entry);
            }
            return stream.length > round + 1;
        });
        turn.sort((a, b) => priority(a, b, direction));
        for (const item of turn) {
            result.push(item);
        }
    }
    return result;
}

export function readingOrder(entries: QueueEntry[], direction: SortDirection) {
    // Each stream belongs to one folder. Group the streams so the second
    // pass visits each stream once, even in a large backlog.
    const streams = Map.groupBy(entries, (entry) => entry.order.stream);
    const groups = Map.groupBy(
        streams.values(),
        ([first]) => first?.order.group,
    );
    const queues: QueueEntry[][] = [];
    for (const group of groups.values()) {
        for (const stream of group) {
            stream.sort(
                stream[0]?.order.direction === "oldest" ? oldest : newest,
            );
        }
        queues.push(
            interleave(group, group[0]?.[0]?.order.groupDirection ?? direction),
        );
    }
    return interleave(queues, direction);
}

export interface StoryHeadline {
    id: number;
    sourceId: number;
    title: string;
    url: string | null;
    time: number;
    hasMedia: boolean;
    xPostKind?: XPostKind | null;
    xQuotedId?: string | null;
    xThreadId?: string | null;
}

export interface ReadingOrder {
    entries: QueueEntry[];
    direction: SortDirection;
    groupRelatedArticles: boolean;
    loadHeadlines: (ids: number[]) => ReadonlyMap<number, StoryHeadline>;
    recentReads: () => { now: number; read: StoryHeadline[] };
}
