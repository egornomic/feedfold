import { compareXPostIds, xPostId } from "../x.js";
import type { QueueEntry, StoryHeadline } from "./ordering.js";

const MINUTE = 60_000;

interface Post {
    row: QueueEntry;
    item: StoryHeadline;
    id: string;
}

function acceptsPost(group: Post[], row: QueueEntry) {
    const first = group[0]?.row;
    return first && row.sortAt - first.sortAt <= 30 * MINUTE;
}

// Form each timeline in publication order, independent of feed direction
// and when a mirror delivered the posts. RSS times only resolve to seconds.
export function xPostGroups(
    entries: QueueEntry[],
    headlines: ReadonlyMap<number, StoryHeadline>,
) {
    const posts: Post[] = [];
    for (const row of entries) {
        const item = headlines.get(row.id);
        if (item?.xPostKind !== "post" && item?.xPostKind !== "self-reply") {
            continue;
        }
        const id = xPostId(item.url);
        if (id) {
            posts.push({ row, item, id });
        }
    }
    const groups = new Map<number, QueueEntry[]>();
    for (const timeline of Map.groupBy(
        posts,
        ({ item }) => item.sourceId,
    ).values()) {
        timeline.sort(
            (a, b) =>
                a.row.sortAt - b.row.sortAt || compareXPostIds(a.id, b.id),
        );
        const byPost = new Map<string, Post[]>();
        const threads = new Map<string, Post[]>();
        const grouped = new Set<Post[]>();
        let latest: Post[] = [];
        for (const post of timeline) {
            const { row, item, id } = post;
            // Quotes identify an exact post. Self-replies identify only the
            // writer, so use the most recent group in that timeline.
            const quoted = item.xQuotedId
                ? byPost.get(item.xQuotedId)
                : undefined;
            const last = latest.at(-1);
            if (item.xThreadId) {
                // A verified conversation can span days and unrelated posts.
                latest = threads.get(item.xThreadId) ?? [];
                threads.set(item.xThreadId, latest);
            } else if (quoted && acceptsPost(quoted, row)) {
                latest = quoted;
            } else if (
                !acceptsPost(latest, row) ||
                (last &&
                    item.xPostKind !== "self-reply" &&
                    (last.item.xThreadId ||
                        row.sortAt - last.row.sortAt > MINUTE))
            ) {
                latest = [];
            }
            latest.push(post);
            byPost.set(id, latest);
            grouped.add(latest);
        }
        // RSS and conversation pages can report different dates for a
        // post. Read each verified thread in the author's original order.
        for (const thread of threads.values()) {
            thread.sort((a, b) => compareXPostIds(a.id, b.id));
        }
        for (const group of grouped) {
            const rows = group.map(({ row }) => row);
            for (const row of rows) {
                groups.set(row.id, rows);
            }
        }
    }
    return groups;
}
