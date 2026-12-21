import { z } from "zod";
import type { ArticleStream } from "./article-ordering.js";
import type { ArticleQuery, SortDirection } from "./types.js";

interface ArticlePosition {
    id: number;
    sortAt: number;
}

export interface QueueEntry extends ArticlePosition {
    feedId: number | null;
    order: ArticleStream;
    contentBytes?: number | undefined;
}

type Boundary = ArticlePosition & { consumed: number; group: number };
type Cursor = Map<number, Boundary>;

// Use numeric group IDs and millisecond timestamps to keep 300 groups within
// the request URL limit. Zero is the root, negative IDs identify feed streams.
const boundaries = z.array(
    z.tuple([
        z.int(),
        z.int(),
        z.int(),
        z.int().positive(),
        z.int().positive(),
    ]),
);

function decodeCursor<T>(value: string, schema: z.ZodType<T>): T | null {
    try {
        return schema.parse(
            JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))),
        );
    } catch {
        return null;
    }
}

function encodeCursor(rows: unknown): string {
    return btoa(JSON.stringify(rows))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
}

function newest(a: ArticlePosition, b: ArticlePosition) {
    return b.sortAt - a.sortAt || b.id - a.id;
}

function oldest(a: ArticlePosition, b: ArticlePosition) {
    return -newest(a, b);
}

function pageWindow<T extends QueueEntry>(
    ranked: Ranked<T>[],
    query: ArticleQuery,
    limit: number,
) {
    const findAnchor = query.anchorId !== undefined && !query.cursor;
    const anchor = findAnchor
        ? ranked.findIndex(({ entry }) => entry.id === query.anchorId)
        : -1;
    const start = Math.max(0, anchor - Math.floor(limit / 2));
    // Stop after a complete post so large newsletters do not hold up the
    // first screen. Keep the requested window around a linked article.
    let end = start + limit;
    if (query.includeContent && !findAnchor) {
        let bytes = 0;
        for (let index = start; index < Math.min(end, ranked.length); index++) {
            bytes += ranked[index]?.entry.contentBytes ?? 0;
            if (bytes >= 128 * 1024 && index > start) {
                end = index + 1;
                break;
            }
        }
    }
    return {
        end,
        entries: ranked.slice(start, end).map(({ entry }) => entry),
        anchorIndex: anchor < 0 ? null : anchor - start,
    };
}

// A feed can drop out of Unread or expose older articles between requests.
// Remember the feeds already shown and, for a split pair, its second article.
const feedCursor = z.tuple([z.int().positive().nullable(), z.array(z.int())]);

function groupedPage<T extends QueueEntry>(
    entries: T[],
    query: ArticleQuery,
    limit: number,
    direction: SortDirection,
) {
    const cursor = query.cursor
        ? decodeCursor(query.cursor, feedCursor)
        : ([null, []] as const);
    if (!cursor) {
        return null;
    }
    const [pendingId, previous] = cursor;
    const seen = new Set(previous);
    // A detached save has no subscription to open for its older articles.
    const feedKey = ({ entry }: Ranked<T>) => entry.feedId ?? -entry.id;
    const groups = new Map<number, Ranked<T>[]>();
    const ranked: Ranked<T>[] = [];
    // The first appearance of each feed in the reading order sets its position.
    for (const item of rankEntries(entries, direction)) {
        const key = feedKey(item);
        if (item.entry.id === pendingId) {
            ranked.push(item);
        } else if (!seen.has(key)) {
            const group = groups.get(key);
            if (!group) {
                groups.set(key, [item]);
            } else if (group.length < 2) {
                group.push(item);
            } else if (!query.cursor && item.entry.id === query.anchorId) {
                group[1] = item;
            }
        }
    }
    for (const group of groups.values()) {
        ranked.push(...group);
    }
    const { end, ...page } = pageWindow(ranked, query, limit);
    const next = ranked[end];
    if (next) {
        for (const item of ranked.slice(0, end)) {
            seen.add(feedKey(item));
        }
    }
    return {
        ...page,
        nextCursor: next
            ? encodeCursor([
                  seen.has(feedKey(next)) ? next.entry.id : null,
                  [...seen],
              ])
            : null,
    };
}

interface Ranked<T> {
    entry: T;
    streamRound: number;
    round: number;
}

function comparePriority(
    a: QueueEntry,
    b: QueueEntry,
    direction: SortDirection,
) {
    const compare = direction === "oldest" ? oldest : newest;
    const date =
        direction === "oldest" ? a.sortAt - b.sortAt : b.sortAt - a.sortAt;
    return date + b.order.bonus - a.order.bonus || compare(a, b);
}

function rankEntries<T extends QueueEntry>(
    entries: T[],
    direction: SortDirection,
    cursor: Cursor = new Map(),
    limit = Infinity,
) {
    // Include streams that have disappeared from Unread since the last page.
    const consumed = new Map<number, number>();
    for (const boundary of cursor.values()) {
        consumed.set(
            boundary.group,
            (consumed.get(boundary.group) ?? 0) + boundary.consumed,
        );
    }
    const groups = new Map<number, Ranked<T>[]>();
    for (const [stream, items] of Map.groupBy(
        entries,
        (entry) => entry.order.stream,
    )) {
        const boundary = cursor.get(stream);
        const order = items[0]?.order;
        if (!order) {
            continue;
        }
        const group = groups.get(order.group) ?? [];
        groups.set(order.group, group);
        const compare = order.direction === "oldest" ? oldest : newest;
        let streamRound = boundary?.consumed ?? 0;
        for (const entry of items.sort(compare)) {
            if (boundary && compare(entry, boundary) <= 0) {
                continue;
            }
            group.push({ entry, streamRound: streamRound++, round: 0 });
            if (streamRound > (boundary?.consumed ?? 0) + limit) {
                break;
            }
        }
    }
    const ranked: Ranked<T>[] = [];
    for (const [id, group] of groups) {
        group.sort(
            (a, b) =>
                a.streamRound - b.streamRound ||
                comparePriority(a.entry, b.entry, a.entry.order.groupDirection),
        );
        let round = consumed.get(id) ?? 0;
        for (const item of group) {
            item.round = round++;
            ranked.push(item);
        }
    }
    return ranked.sort(
        (a, b) =>
            a.round - b.round || comparePriority(a.entry, b.entry, direction),
    );
}

export function articlePage<T extends QueueEntry>(
    entries: T[],
    query: ArticleQuery,
    direction: SortDirection,
) {
    const limit = Math.max(1, Math.min(query.limit ?? 200, 500));
    if (query.groupBy === "feed" && query.feedId === undefined) {
        return groupedPage(entries, query, limit, direction);
    }
    const rows = query.cursor ? decodeCursor(query.cursor, boundaries) : [];
    if (!rows) {
        return null;
    }
    const cursor: Cursor = new Map(
        rows.map(([stream, group, sortAt, id, consumed]) => [
            stream,
            { group, sortAt, id, consumed },
        ]),
    );
    const findAnchor = query.anchorId !== undefined && !query.cursor;
    const ranked = rankEntries(
        entries,
        direction,
        cursor,
        findAnchor ? Infinity : limit,
    );
    const { end, ...page } = pageWindow(ranked, query, limit);
    const more = end < ranked.length;
    if (more) {
        for (const { entry, streamRound } of ranked.slice(0, end)) {
            cursor.set(entry.order.stream, {
                group: entry.order.group,
                sortAt: entry.sortAt,
                id: entry.id,
                consumed: streamRound + 1,
            });
        }
    }
    return {
        ...page,
        nextCursor: more
            ? encodeCursor(
                  Array.from(cursor, ([stream, item]) => [
                      stream,
                      item.group,
                      item.sortAt,
                      item.id,
                      item.consumed,
                  ]),
              )
            : null,
    };
}
