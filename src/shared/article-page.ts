import { orderedArticleIds, type ReadingOrder } from "./article-ordering.js";
import {
    type ArticleContinuation,
    type ArticlePageRequest,
    type ArticleQuery,
    articlePageSize,
    MAX_ARTICLE_PAGE_SIZE,
} from "./types.js";

const IDLE_MS = 2 * 60 * 60 * 1000;
const MAX_PER_ACCOUNT = 16;
const MAX_SNAPSHOTS = 512;
const MAX_BYTES = 64 * 1024 * 1024;

interface Snapshot {
    userId: number;
    query: ArticleQuery;
    ids: Float64Array;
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
    contentBytes?: number;
}

type Select<T> = (query: ArticleQuery, ids: number[]) => T[];

// Read from the live library in page-sized batches. Yield an empty slot
// for a lost match so the cursor advances past it and the page fills up.
function* pageEntries<T extends PageEntry>(
    ids: Float64Array,
    start: number,
    limit: number,
    query: ArticleQuery,
    select: Select<T>,
) {
    let offset = start;
    while (offset < ids.length) {
        // If a rule or unsubscribe emptied the page, scan ahead in bulk.
        const size = offset === start ? limit : MAX_ARTICLE_PAGE_SIZE;
        const batch = Array.from(ids.subarray(offset, offset + size));
        offset += batch.length;
        const matches = new Map(
            select(query, batch).map((entry) => [entry.id, entry]),
        );
        for (const id of batch) {
            yield matches.get(id);
        }
    }
}

export class ArticleSnapshots {
    private readonly snapshots = new Map<string, Snapshot>();
    private bytes = 0;

    private remove(key: string, snapshot: Snapshot) {
        this.snapshots.delete(key);
        this.bytes -= snapshot.ids.byteLength;
    }

    prune() {
        const cutoff = Date.now() - IDLE_MS;
        for (const [key, snapshot] of this.snapshots) {
            if (snapshot.lastUsed > cutoff) {
                break;
            }
            this.remove(key, snapshot);
        }
    }

    private store(userId: number, query: ArticleQuery, ids: Float64Array) {
        const owned = [...this.snapshots].filter(
            ([, item]) => item.userId === userId,
        );
        if (owned.length >= MAX_PER_ACCOUNT && owned[0]) {
            this.remove(...owned[0]);
        }
        for (const [key, snapshot] of this.snapshots) {
            if (
                this.bytes + ids.byteLength <= MAX_BYTES &&
                this.snapshots.size < MAX_SNAPSHOTS
            ) {
                break;
            }
            this.remove(key, snapshot);
        }
        const key = crypto.randomUUID();
        this.snapshots.set(key, { userId, query, ids, lastUsed: Date.now() });
        this.bytes += ids.byteLength;
        return key;
    }

    private resume(
        userId: number,
        { cursor, includeContent }: ArticleContinuation,
    ) {
        const key = cursor.slice(0, 36);
        const snapshot = this.snapshots.get(key);
        const start = Number.parseInt(cursor.slice(37), 16);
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
            anchorIndex: null,
            query:
                includeContent === undefined
                    ? snapshot.query
                    : { ...snapshot.query, includeContent },
            ids: snapshot.ids,
        };
    }

    page<T extends PageEntry>(
        userId: number,
        request: ArticlePageRequest,
        order: (query: ArticleQuery) => ReadingOrder,
        select: Select<T>,
    ) {
        this.prune();
        const { key, start, anchorIndex, query, ids } =
            "cursor" in request
                ? this.resume(userId, request)
                : {
                      key: null,
                      query: request,
                      ...orderedArticleIds(
                          order(request),
                          request,
                          (filters, id) => select(filters, [id]).length > 0,
                      ),
                  };
        const { anchorId, ...filters } = query;
        const limit = articlePageSize(query);
        const entries: T[] = [];
        let end = start;
        let bytes = 0;
        for (const entry of pageEntries(ids, start, limit, query, select)) {
            end++;
            if (!entry) {
                continue;
            }
            entries.push(entry);
            bytes += entry.contentBytes ?? 0;
            // Keep the full window around a direct link. Otherwise stop
            // after a complete post once the content budget is reached.
            if (
                entries.length >= limit ||
                (query.includeContent &&
                    anchorId === undefined &&
                    entries.length >= 2 &&
                    bytes >= 128 * 1024)
            ) {
                break;
            }
        }
        let nextCursor = null;
        if (end < ids.length) {
            const reference = key ?? this.store(userId, filters, ids);
            nextCursor = `${reference}.${end.toString(16).padStart(8, "0")}`;
        }
        return {
            query,
            entries,
            nextCursor,
            anchorIndex,
        };
    }
}
