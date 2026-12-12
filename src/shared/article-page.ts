import { z } from "zod";
import type { ArticleQuery, FolderSortDirection } from "./types.js";

interface ArticlePosition {
    id: number;
    sortAt: number;
}

export interface QueueEntry extends ArticlePosition {
    group: number;
    direction: FolderSortDirection;
}

type Boundary = ArticlePosition & { consumed: number };
type Cursor = Map<number, Boundary>;

// Use numeric group IDs and millisecond timestamps to keep 300 groups within
// the request URL limit. Zero is the root, negative IDs are feed overrides.
const boundaries = z.array(
    z.tuple([z.int(), z.int(), z.int().positive(), z.int().positive()]),
);

function decodeCursor(value: string): Cursor | null {
    try {
        const rows = boundaries.parse(
            JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))),
        );
        return new Map(
            rows.map(([group, sortAt, id, consumed]) => [
                group,
                { sortAt, id, consumed },
            ]),
        );
    } catch {
        return null;
    }
}

function encodeCursor(cursor: Cursor): string {
    const rows = Array.from(cursor, ([group, { sortAt, id, consumed }]) => [
        group,
        sortAt,
        id,
        consumed,
    ]);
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

// Give each group one turn per round. Dates break ties between groups,
// even when one group reads from oldest to newest.
export function articlePage<T extends QueueEntry>(
    entries: T[],
    query: ArticleQuery,
) {
    const cursor: Cursor | null = query.cursor
        ? decodeCursor(query.cursor)
        : new Map();
    if (!cursor) {
        return null;
    }
    const limit = Math.max(1, Math.min(query.limit ?? 200, 500));
    const findAnchor = query.anchorId !== undefined && !query.cursor;
    const ranked: { entry: T; round: number }[] = [];
    for (const [group, items] of Map.groupBy(entries, (entry) => entry.group)) {
        const boundary = cursor.get(group);
        const compare = items[0]?.direction === "oldest" ? oldest : newest;
        let round = boundary?.consumed ?? 0;
        for (const entry of items.sort(compare)) {
            if (boundary && compare(entry, boundary) <= 0) {
                continue;
            }
            ranked.push({ entry, round: round++ });
            // A single group can contribute at most one page and one lookahead.
            if (!findAnchor && round > (boundary?.consumed ?? 0) + limit) {
                break;
            }
        }
    }
    ranked.sort((a, b) => a.round - b.round || newest(a.entry, b.entry));
    const anchor = findAnchor
        ? ranked.findIndex(({ entry }) => entry.id === query.anchorId)
        : -1;
    const start = Math.max(0, anchor - Math.floor(limit / 2));
    const end = start + limit;
    const more = end < ranked.length;
    if (more) {
        for (const { entry, round } of ranked.slice(0, end)) {
            cursor.set(entry.group, {
                sortAt: entry.sortAt,
                id: entry.id,
                consumed: round + 1,
            });
        }
    }
    return {
        entries: ranked.slice(start, end).map(({ entry }) => entry),
        anchorIndex: anchor < 0 ? null : anchor - start,
        nextCursor: more ? encodeCursor(cursor) : null,
    };
}
