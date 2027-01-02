import type {
    ArticleContinuation,
    ArticleListRequest,
    ArticlePageRequest,
    ArticleQuery,
} from "../api/inputs.js";
import { MAX_ARTICLE_PAGE_SIZE } from "../reading-options.js";
import {
    type QueueEntry,
    type ReadingOrder,
    readingOrder,
} from "./ordering.js";
import { articlePageSize, groupsByFeed } from "./query.js";
import {
    balanceUnread,
    feedHeadlines,
    type PreviewChanges,
} from "./stories.js";

const IDLE_MS = 2 * 60 * 60 * 1000;
const MAX_PER_ACCOUNT = 16;
const MAX_SNAPSHOTS = 512;
const MAX_BYTES = 64 * 1024 * 1024;

interface Positions {
    ids: Float64Array;
    storyIds: Float64Array | undefined;
}

export interface PageOrder extends Positions {
    start: number;
    anchorIndex: number | null;
}

export interface GroupedPreparation {
    previews: PreviewChanges;
    progress: (order: PageOrder) => void;
}

function bytes({ ids, storyIds }: Positions) {
    return ids.byteLength + (storyIds?.byteLength ?? 0);
}

interface Snapshot extends Positions {
    userId: number;
    query: ArticleQuery;
    firstPageStart: number;
    lastUsed: number;
}

export class SnapshotExpired extends Error {
    readonly code = "snapshot_expired";

    constructor() {
        super("This article page has expired. Reload the list.");
    }
}

interface PageEntry {
    id: number;
    storyId?: number;
}

type Select<T> = (query: ArticleQuery, ids: number[]) => T[];

export function cursorSnapshot({ cursor }: ArticleContinuation) {
    return cursor.slice(0, 36);
}

// Detached saves have no subscription in which to see more.
function feedKey(entry: QueueEntry) {
    return entry.feedId ?? -entry.id;
}

export function orderedArticleIds(
    order: ReadingOrder,
    query: ArticleQuery,
    matches: (filter: ArticleQuery, id: number) => boolean,
    preparation?: GroupedPreparation,
): PageOrder {
    const { entries, direction, loadHeadlines } = order;
    const { anchorId, ...filters } = query;
    const grouped = groupsByFeed(query);
    const unread = query.state === "unread" && !query.search;
    const groupStories = unread && order.groupRelatedArticles;
    let rows = readingOrder(entries, direction);
    if (query.groupBy) {
        rows = feedHeadlines(
            [...Map.groupBy(rows, feedKey).values()],
            query,
            groupStories ? loadHeadlines : undefined,
            preparation && anchorId === undefined
                ? (page) =>
                      preparation.progress(positions(page, groupStories, -1, 0))
                : undefined,
            preparation?.previews,
        );
    } else if (unread) {
        rows = balanceUnread(rows, order);
    }
    const anchor =
        anchorId === undefined
            ? -1
            : rows.findIndex((entry) => entry.id === anchorId);
    const limit = articlePageSize(query);
    const start = Math.max(0, anchor - Math.floor(limit / 2));
    const end = start + limit;
    // A linked story outside the filter gets a place on the first page
    // only. Other feeds retain their usual turns after the linked pair.
    if (
        grouped &&
        anchorId !== undefined &&
        anchor >= 0 &&
        end < rows.length &&
        !matches(filters, anchorId)
    ) {
        const shown = new Set(rows.slice(0, end).map(feedKey));
        const regular = readingOrder(
            entries.filter((entry) => entry.id !== anchorId),
            direction,
        );
        const feeds = Map.groupBy(rows, feedKey);
        const order = new Set([...shown, ...regular.map(feedKey)]);
        rows = [...order].flatMap((key) => feeds.get(key) ?? []);
    }
    return positions(rows, groupStories, anchor, start);
}

function positions(
    rows: QueueEntry[],
    groupStories: boolean,
    anchor: number,
    start: number,
): PageOrder {
    // Keep only IDs. SQLite article IDs can exceed 32 bits.
    const ids = new Float64Array(rows.length);
    const lastStory = groupStories
        ? rows.findLastIndex((row) => row.storyId)
        : -1;
    const storyIds =
        lastStory < 0 ? undefined : new Float64Array(lastStory + 1);
    for (const [index, row] of rows.entries()) {
        ids[index] = row.id;
        if (row.storyId && storyIds) {
            storyIds[index] = row.storyId;
        }
    }
    return {
        start,
        ids,
        storyIds,
        anchorIndex: anchor < 0 ? null : anchor - start,
    };
}

function readPage<T extends PageEntry>(
    { ids, storyIds }: Positions,
    start: number,
    query: ArticleQuery,
    select: Select<T>,
    throughStory: boolean,
) {
    const limit = articlePageSize(query);
    const story = throughStory && storyIds?.[start];
    const entries: T[] = [];
    let end = start;
    while (end < ids.length) {
        // If a rule or unsubscribe emptied the page, scan ahead in bulk.
        const size = end === start ? limit : MAX_ARTICLE_PAGE_SIZE;
        // A group continuation only needs the rest of this story.
        let stop = end + size;
        if (story) {
            stop = end;
            while (stop < end + size && storyIds?.[stop] === story) {
                stop++;
            }
            if (stop === end) {
                break;
            }
        }
        const batch = Array.from(ids.subarray(end, stop));
        const matches = new Map(
            select(query, batch).map((entry) => [entry.id, entry]),
        );
        for (const id of batch) {
            // Advance past articles that no longer match without counting them.
            end++;
            const entry = matches.get(id);
            if (!entry) {
                continue;
            }
            const storyId = storyIds?.[end - 1];
            entries.push(storyId ? { ...entry, storyId } : entry);
            if (entries.length >= limit) {
                return { entries, end };
            }
        }
    }
    return { entries, end };
}

// Each article occurs once. When a refresh changes the front of the list,
// the IDs that still match at the end cannot occur in either remaining part.
function removedArticles(previous: Float64Array, current: Float64Array) {
    let oldEnd = previous.length;
    let newEnd = current.length;
    while (oldEnd && newEnd && previous[oldEnd - 1] === current[newEnd - 1]) {
        oldEnd--;
        newEnd--;
    }
    const matches = new Set(current.subarray(0, newEnd));
    const removed = [];
    for (const id of previous.subarray(0, oldEnd)) {
        if (!matches.has(id)) {
            removed.push(id);
        }
    }
    return removed;
}

export class ArticleSnapshots {
    private readonly snapshots = new Map<string, Snapshot>();
    private bytes = 0;

    discard(key: string) {
        const snapshot = this.snapshots.get(key);
        if (!snapshot) {
            return;
        }
        this.snapshots.delete(key);
        this.bytes -= bytes(snapshot);
    }

    prune() {
        const cutoff = Date.now() - IDLE_MS;
        for (const [key, snapshot] of this.snapshots) {
            if (snapshot.lastUsed > cutoff) {
                break;
            }
            this.discard(key);
        }
    }

    store(
        userId: number,
        { anchorId, ...query }: ArticleQuery,
        { ids, storyIds, start }: PageOrder,
        key: string = crypto.randomUUID(),
    ) {
        const positions = { ids, storyIds };
        const owned = [...this.snapshots].filter(
            ([, item]) => item.userId === userId,
        );
        if (owned.length >= MAX_PER_ACCOUNT && owned[0]) {
            this.discard(owned[0][0]);
        }
        for (const key of this.snapshots.keys()) {
            if (
                this.bytes + bytes(positions) <= MAX_BYTES &&
                this.snapshots.size < MAX_SNAPSHOTS
            ) {
                break;
            }
            this.discard(key);
        }
        this.snapshots.set(key, {
            userId,
            query,
            firstPageStart: start,
            ...positions,
            lastUsed: Date.now(),
        });
        this.bytes += bytes(positions);
        return key;
    }

    extend(key: string, order: PageOrder) {
        const previous = this.snapshots.get(key);
        // A newer list may already have evicted this one.
        if (!previous) {
            return;
        }
        this.discard(key);
        this.store(previous.userId, previous.query, order, key);
    }

    private open<T extends PageEntry>(
        { previousSnapshot, ...query }: ArticleListRequest,
        order: (query: ArticleQuery) => ReadingOrder | PageOrder,
        select: Select<T>,
    ) {
        const result = order(query);
        return {
            key: null,
            query,
            previous: previousSnapshot
                ? this.snapshots.get(previousSnapshot)
                : undefined,
            ...("ids" in result
                ? result
                : orderedArticleIds(
                      result,
                      query,
                      (filters, id) => select(filters, [id]).length > 0,
                  )),
        };
    }

    private resume(userId: number, request: ArticleContinuation) {
        const key = cursorSnapshot(request);
        const snapshot = this.snapshots.get(key);
        const start = Number.parseInt(request.cursor.slice(37), 16);
        if (
            !snapshot ||
            snapshot.userId !== userId ||
            start >= snapshot.ids.length
        ) {
            throw new SnapshotExpired();
        }
        snapshot.lastUsed = Date.now();
        this.snapshots.delete(key);
        this.snapshots.set(key, snapshot);
        return {
            key,
            start,
            previous: undefined,
            anchorIndex: null,
            query: snapshot.query,
            // Pages before a linked article stop where its first page began.
            ids:
                start < snapshot.firstPageStart
                    ? snapshot.ids.subarray(0, snapshot.firstPageStart)
                    : snapshot.ids,
            storyIds: snapshot.storyIds,
        };
    }

    page<T extends PageEntry>(
        userId: number,
        request: ArticlePageRequest,
        order: (query: ArticleQuery) => ReadingOrder | PageOrder,
        select: Select<T>,
    ) {
        this.prune();
        const { key, start, anchorIndex, query, ids, storyIds, previous } =
            "cursor" in request
                ? this.resume(userId, request)
                : this.open(request, order, select);
        const positions = { ids, storyIds, start, anchorIndex };
        const { entries, end } = readPage(
            positions,
            start,
            query,
            select,
            "cursor" in request && request.through === "story",
        );
        const reference =
            key ?? (ids.length ? this.store(userId, query, positions) : null);
        const cursor = (offset: number) =>
            `${reference}.${offset.toString(16).padStart(8, "0")}`;
        // A linked page can start partway through an earlier story.
        const firstStory = anchorIndex !== null && storyIds?.[start];
        const lead = firstStory ? ids.indexOf(firstStory) : -1;
        const more = end < ids.length;
        const last = entries.at(-1)?.storyId;
        // A Balanced delivery can push stories from the middle of the loaded
        // list onto a later page. Only the complete orders tell us what left.
        let removedIds: number[] | undefined;
        if (more && previous?.userId === userId && !groupsByFeed(query)) {
            removedIds = removedArticles(previous.ids, ids);
        }
        return {
            query,
            entries,
            nextCursor: more ? cursor(end) : null,
            ...(more &&
                last &&
                last === storyIds?.[end] && { continuesStory: true as const }),
            ...(lead >= 0 &&
                lead < start && { storyStartCursor: cursor(lead) }),
            anchorIndex,
            ...(!key && reference && { snapshotId: reference }),
            ...(removedIds && { removedIds }),
        };
    }
}
