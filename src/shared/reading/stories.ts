import type { ArticleQuery } from "../api/reading-inputs.js";
import type { SortDirection } from "../reading-options.js";
import { matchHeadlines, STORY_WINDOW } from "./headline-matching.js";
import type { QueueEntry, ReadingOrder, StoryHeadline } from "./ordering.js";
import { articlePageSize, groupsByFeed } from "./query.js";
import { xPostGroups } from "./x-threads.js";

const HOUR = 3_600_000;

const QUEUE_LIMIT = 1_000;
const LOOKAHEAD = 16;

interface Story {
    lead: QueueEntry;
    members: QueueEntry[];
    // A timeline takes the position of its first appearance in the queue.
    first: QueueEntry;
}

function storyRows({ lead, members }: Story) {
    if (!members.length) {
        return [lead];
    }
    return [lead, ...members].map((row) => ({ ...row, storyId: lead.id }));
}

type Matches = ReturnType<typeof matchHeadlines>;

function group(
    entries: QueueEntry[],
    incoming: ReadonlyMap<number, StoryHeadline>,
    matches: Matches,
    preview = false,
) {
    const posts = xPostGroups(entries, incoming);
    const stories = new Map<number, Story>();

    function findStory(row: QueueEntry) {
        const id = matches.findLead(row);
        return id === undefined ? undefined : stories.get(id);
    }
    let end = entries.length;
    for (const [index, row] of entries.entries()) {
        if (index === end) {
            break;
        }
        // Place a thread at the first encounter but open its oldest post.
        const timeline = posts.get(row.id);
        const lead = timeline?.[0] ?? row;
        if (timeline && stories.has(lead.id)) {
            continue;
        }
        const existing = findStory(row);
        if (existing) {
            existing.members.push(row);
            continue;
        }
        const story = {
            lead,
            members: timeline?.slice(1) ?? [],
            first: row,
        };
        stories.set(lead.id, story);
        // Only leads accept members. A chain of weak matches cannot bridge two stories.
        matches.addLead(row);
        if (preview && stories.size === 2) {
            // Dates in one feed move in one direction. Nothing beyond the
            // second lead's window can match either preview. Verified X
            // threads are already complete, even across a longer interval.
            end =
                entries.findLastIndex(
                    (candidate, i) =>
                        i === index ||
                        (Math.abs(candidate.sortAt - row.sortAt) <=
                            STORY_WINDOW &&
                            !!findStory(candidate)),
                ) + 1;
        }
    }
    return [...stories.values()];
}

function pair<T>(items: T[], linked: T | undefined) {
    const result = items.slice(0, 2);
    if (linked !== undefined && linked !== result[0]) {
        result[1] = linked;
    }
    return result;
}

export interface FeedPreview {
    ids: readonly number[];
    headlines: QueueEntry[];
}

export interface FeedPreviews {
    progress: (rows: QueueEntry[]) => void;
    previous: ReadonlyMap<number, FeedPreview>;
    edited: ReadonlySet<number>;
    current: Map<number, FeedPreview>;
}

function cachedPreview(
    previews: FeedPreviews,
    key: number,
    rows: QueueEntry[],
) {
    const prior = previews.previous.get(key);
    if (prior?.ids.length !== rows.length) {
        return;
    }
    const unchanged = rows.every(
        ({ id }, index) => id === prior.ids[index] && !previews.edited.has(id),
    );
    if (!unchanged) {
        return;
    }
    previews.current.set(key, prior);
    return prior.headlines;
}

// Order stays local to each feed. Only the overview limits the number of
// stories, and a direct link reserves one slot for its entire story.
export function feedHeadlines(
    feeds: QueueEntry[][],
    query: ArticleQuery,
    load: ReadingOrder["loadHeadlines"] | undefined,
    previews?: FeedPreviews,
) {
    const preview = groupsByFeed(query);
    const { anchorId } = query;
    function headlines(rows: QueueEntry[]) {
        const linked =
            preview && anchorId !== undefined
                ? rows.find((row) => row.id === anchorId)
                : undefined;
        if (!load || rows.length < 2 || !rows[0]?.order.balanced) {
            return preview ? pair(rows, linked) : rows;
        }
        // A linked preview can replace the second story. Only reuse ordinary
        // previews with exactly the same visible articles in the same order.
        const ordinaryPreview = preview && !linked;
        const key = ordinaryPreview ? rows[0].feedId : null;
        const cached =
            previews && key !== null && cachedPreview(previews, key, rows);
        if (cached) {
            return cached;
        }
        // Only these titles can affect this feed's stories and word weights.
        const ids = rows.map((row) => row.id);
        const titles = load(ids);
        const matches = matchHeadlines(titles, "feed");
        const stories = group(rows, titles, matches, ordinaryPreview);
        const anchor =
            linked &&
            stories.find(
                ({ lead, members }) =>
                    lead === linked || members.includes(linked),
            );
        const articles = (preview ? pair(stories, anchor) : stories).flatMap(
            storyRows,
        );
        if (previews && key !== null) {
            previews.current.set(key, { ids, headlines: articles });
        }
        return articles;
    }

    const result: QueueEntry[] = [];
    let next = articlePageSize(query);
    for (const feed of feeds) {
        // Finish a whole feed and look one article ahead. This also tells
        // the reader if the last story continues on the next page.
        if (previews && anchorId === undefined && result.length > next) {
            previews.progress(result);
            // Double the interval so copying all prefixes together costs
            // less than copying the complete order twice.
            next = result.length * 2;
        }
        for (const article of headlines(feed)) {
            result.push(article);
        }
    }
    return result;
}

// Work in positions relative to the existing folder rotation. A busy source
// yields a few places to a new one, but can never wait indefinitely.
function rank(
    stories: Story[],
    matches: Matches,
    direction: SortDirection,
    now: number,
) {
    const pending = stories.map((story, index) => {
        // Keep a morning's arrivals on equal footing. After that, yield one
        // place per six hours, retaining the bonus for infrequent publishers.
        const row = story.first;
        const age =
            direction === "oldest"
                ? 0
                : Math.max(0, now - row.sortAt - row.order.bonus - 8 * HOUR);
        const priority =
            index +
            Math.min(48, Math.floor(age / (6 * HOUR))) +
            (matches.alreadyRead(row.id) ? 14 : 0);
        return { ...story, priority };
    });
    const result: Story[] = [];
    const seen = new Map<number | null, { count: number; last: number }>();
    const folders = new Set<number>();
    while (pending.length) {
        const streams = new Set<number>();
        let best = Infinity;
        let index = 0;
        for (const [i, story] of pending.entries()) {
            if (i === LOOKAHEAD) {
                break;
            }
            const { stream, group } = story.lead.order;
            const { feedId } = story.lead;
            // Only the next article from each feed or chronological folder
            // can compete. Never reverse the reader's chosen direction.
            if (streams.has(stream)) {
                continue;
            }
            streams.add(stream);
            // Give a new publisher the largest lift. Prefer an unvisited
            // folder on close calls. After three items, space out repeats.
            const previous = seen.get(feedId);
            const spacing =
                previous && previous.count >= 3
                    ? Math.max(0, 4 - (result.length - previous.last))
                    : 0;
            const cost =
                story.priority +
                (previous ? 10 : 0) +
                (folders.has(group) ? 2 : 0) +
                spacing * 4;
            if (cost < best) {
                best = cost;
                index = i;
            }
        }
        const [next] = pending.splice(index, 1);
        if (next) {
            const { feedId } = next.lead;
            folders.add(next.lead.order.group);
            seen.set(feedId, {
                count: (seen.get(feedId)?.count ?? 0) + 1,
                last: result.length,
            });
            result.push(next);
        }
    }
    return result;
}

export function balanceUnread(rows: QueueEntry[], order: ReadingOrder) {
    const head = rows.slice(0, QUEUE_LIMIT);
    const ids = head.filter((row) => row.order.balanced).map((row) => row.id);
    if (!ids.length || head.length < 2) {
        return rows;
    }
    const { now, read } = order.recentReads();
    const incoming =
        order.groupRelatedArticles || read.length
            ? order.loadHeadlines(ids)
            : new Map<number, StoryHeadline>();
    const matches = matchHeadlines(incoming, "library", read);
    const stories = order.groupRelatedArticles
        ? group(head, incoming, matches)
        : head.map((lead) => ({ lead, first: lead, members: [] }));
    const ranked = rank(stories, matches, order.direction, now).flatMap(
        storyRows,
    );
    rows.splice(0, head.length, ...ranked);
    return rows;
}
