import { z } from "zod";
import type { ArticleStream } from "./article-ordering.js";
import type { ArticleQuery, SortDirection } from "./types.js";

interface ArticlePosition {
    id: number;
    sortAt: number;
}

export interface QueueEntry extends ArticlePosition {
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

function decodeCursor(value: string): Cursor | null {
    try {
        const rows = boundaries.parse(
            JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))),
        );
        return new Map(
            rows.map(([stream, group, sortAt, id, consumed]) => [
                stream,
                { group, sortAt, id, consumed },
            ]),
        );
    } catch {
        return null;
    }
}

function encodeCursor(cursor: Cursor): string {
    const rows = Array.from(
        cursor,
        ([stream, { group, sortAt, id, consumed }]) => [
            stream,
            group,
            sortAt,
            id,
            consumed,
        ],
    );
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

export function articlePage<T extends QueueEntry>(
    entries: T[],
    query: ArticleQuery,
    direction: SortDirection,
) {
    const cursor: Cursor | null = query.cursor
        ? decodeCursor(query.cursor)
        : new Map();
    if (!cursor) {
        return null;
    }
    const limit = Math.max(1, Math.min(query.limit ?? 200, 500));
    const findAnchor = query.anchorId !== undefined && !query.cursor;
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
            if (
                !findAnchor &&
                streamRound > (boundary?.consumed ?? 0) + limit
            ) {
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
    ranked.sort(
        (a, b) =>
            a.round - b.round || comparePriority(a.entry, b.entry, direction),
    );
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
        entries: ranked.slice(start, end).map(({ entry }) => entry),
        anchorIndex: anchor < 0 ? null : anchor - start,
        nextCursor: more ? encodeCursor(cursor) : null,
    };
}
