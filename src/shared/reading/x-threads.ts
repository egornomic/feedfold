import { xPostId } from "../x.js";
import type { QueueEntry, StoryHeadline } from "./ordering.js";

const MINUTE = 60_000;

function acceptsPost(group: QueueEntry[], row: QueueEntry) {
    const first = group[0];
    return first && row.sortAt - first.sortAt <= 30 * MINUTE;
}

// Form each timeline in publication order, independent of feed direction
// and when a mirror delivered the posts. RSS times only resolve to seconds.
export function xPostGroups(
    entries: QueueEntry[],
    headlines: ReadonlyMap<number, StoryHeadline>,
) {
    const posts = [];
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
                a.row.sortAt - b.row.sortAt ||
                Number(BigInt(a.id) - BigInt(b.id)),
        );
        const byPost = new Map<string, QueueEntry[]>();
        const threads = new Map<string, QueueEntry[]>();
        let latest: QueueEntry[] = [];
        for (const { row, item, id } of timeline) {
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
                    (headlines.get(last.id)?.xThreadId ||
                        row.sortAt - last.sortAt > MINUTE))
            ) {
                latest = [];
            }
            latest.push(row);
            byPost.set(id, latest);
            groups.set(row.id, latest);
        }
    }
    return groups;
}
