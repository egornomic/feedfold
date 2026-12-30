import type { QueueEntry } from "./article-ordering.js";
import type { SortDirection } from "./types.js";
import { type XPostKind, xPostId } from "./x.js";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const STORY_WINDOW = 48 * HOUR;
const QUEUE_LIMIT = 1_000;
const LOOKAHEAD = 16;

export interface StoryHeadline {
    id: number;
    sourceId: number;
    title: string;
    url: string | null;
    date: string;
    hasMedia: boolean | number;
    xPostKind?: XPostKind | null;
    xQuotedId?: string | null;
}

export type LoadHeadlines = (ids: number[]) => {
    unread: StoryHeadline[];
    read: StoryHeadline[];
    now: number;
};

// Keep short names and version numbers. A description can be a sponsorship,
// quoted post or shared channel bio, so only titles enter the index.
const stopWords = new Set(
    [
        "the this how why what you your for with and from about are was will its but",
        "can just now first has have that after more all into than not who would over",
        "new these out when been should here only get one their between some they",
        "still there his her our most too year week gallery video available announced",
        "monday tuesday wednesday thursday friday saturday sunday",
        "january february march april may june july august september october november december",
        "die der das ein eine von und auf den für des mit ist sich zur aus als nicht dem wird auch",
        "les une pour sur dans avec son ses pas plus que est qui par aux comme",
        "czy как что это для или его при так",
    ]
        .join(" ")
        .split(" "),
);

function terms(title: string) {
    const text = title
        .normalize("NFKC")
        .toLowerCase()
        .replace(/^(show|ask|tell|launch) hn:/, "")
        .replace(/([€$£]\d+(?:\.\d+)?)m\b/g, "$1 million")
        .replace(/([€$£]\d+(?:\.\d+)?)bn?\b/g, "$1 billion");
    const words = text.match(/[\p{L}\p{N}]+(?:\.\d+)*/gu) ?? [];
    return new Set(
        words.filter(
            (word) =>
                (word.length >= 3 && !stopWords.has(word)) ||
                /\d|^(ai|uk|us|eu|tv|go)$/.test(word),
        ),
    );
}

function prepare(article: StoryHeadline) {
    const github = article.url?.match(
        /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/(commit|releases)\//i,
    );
    const words =
        github || article.xPostKind ? new Set<string>() : terms(article.title);
    const [first = "", second = ""] = words;
    return {
        ...article,
        link: article.url?.replace(/\/$/, ""),
        time: Date.parse(article.date),
        repository: github?.[2] === "commit" ? github[1] : undefined,
        words,
        first,
        second,
        numbers: [...words].filter((word) => /\d/.test(word)),
        weight: 0,
    };
}

type Headline = ReturnType<typeof prepare>;
type Index = Map<string, Headline[]>;

function acceptsPost(group: QueueEntry[], row: QueueEntry) {
    const first = group[0];
    return (
        first && group.length < 8 && row.sortAt - first.sortAt <= 30 * MINUTE
    );
}

// Form each timeline in publication order, independent of feed direction
// and when a mirror delivered the posts. RSS times only resolve to seconds.
function xPostGroups(entries: QueueEntry[], headlines: Map<number, Headline>) {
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
        let latest: QueueEntry[] = [];
        for (const { row, item, id } of timeline) {
            // Quotes identify an exact post. Self-replies identify only the
            // writer, so use the most recent group in that timeline.
            const quoted = item.xQuotedId
                ? byPost.get(item.xQuotedId)
                : undefined;
            const last = latest.at(-1);
            if (quoted && acceptsPost(quoted, row)) {
                latest = quoted;
            } else if (
                !acceptsPost(latest, row) ||
                (last &&
                    row.sortAt - last.sortAt > MINUTE &&
                    item.xPostKind !== "self-reply")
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

function add(index: Index, headline: Headline, sorted = false) {
    for (const word of headline.words) {
        const bucket = index.get(word);
        if (bucket) {
            // Within one feed dates move in one direction. An expired lead
            // can never match again, even in oldest-first order.
            if (sorted) {
                while (
                    bucket[0] &&
                    Math.abs(headline.time - bucket[0].time) > STORY_WINDOW
                ) {
                    bucket.shift();
                }
            }
            bucket.push(headline);
        } else {
            index.set(word, [headline]);
        }
    }
}

function related(
    a: Headline,
    b: Headline,
    shared: string[],
    score: number,
    read: boolean,
    distinctive: (word: string) => boolean,
) {
    const sameSource = a.sourceId === b.sourceId;
    const sameLink = !sameSource && a.link && a.link === b.link;
    const differentA = a.numbers.some((word) => !b.words.has(word));
    const differentB = b.numbers.some((word) => !a.words.has(word));
    if (read) {
        // A series, a new version or a new broadcast is not a repeat.
        if (
            sameSource ||
            a.hasMedia ||
            b.hasMedia ||
            differentA ||
            differentB
        ) {
            return false;
        }
        return sameLink || (shared.length >= 4 && score >= 0.8);
    }
    if (sameLink) {
        return true;
    }
    if (a.hasMedia && b.hasMedia) {
        return shared.length >= 3 && score >= 0.45;
    }
    if (differentA && differentB) {
        return false;
    }
    const names = shared.filter(distinctive);
    const specific = names.length >= 2;
    if (sameSource) {
        // A recurring suffix alone ("release date, new trailer") is too weak.
        return (
            shared.length >= 3 &&
            score >= (specific ? 0.5 : 0.6) &&
            (a.words.has(b.first) || b.words.has(a.first))
        );
    }
    // A name at the start can survive translation even when the rest of the
    // headline changes. A shared product and version number alone cannot.
    const startsWithName = (h: Headline) =>
        names.includes(h.first) && names.includes(h.second);
    if (a.first === b.first && a.second === b.second && startsWithName(a)) {
        const dated = shared.some((word) => /^20\d{2}$/.test(word));
        return (
            (shared.length >= 3 && (dated || score >= 0.35)) ||
            (Math.min(a.words.size, b.words.size) <= 3 && score >= 0.5)
        );
    }
    if (shared.length >= 3 && (startsWithName(a) || startsWithName(b))) {
        return score >= 0.4;
    }
    return (
        shared.length >= 3 &&
        score >= (shared.length >= 4 && specific ? 0.45 : 0.5)
    );
}

function storyMatcher(headlines: Headline[]) {
    const counts = new Map<string, number>();
    for (const { words } of headlines) {
        for (const word of words) {
            counts.set(word, (counts.get(word) ?? 0) + 1);
        }
    }
    // Weighted cosine on sets of words. Names specific to a story carry more
    // weight than words that occur across many headlines in this queue.
    const weights = new Map(
        [...counts].map(([word, count]) => [
            word,
            Math.log1p(headlines.length / count),
        ]),
    );
    function distinctive(word: string) {
        return (
            word.length >= 3 &&
            /^\p{L}+$/u.test(word) &&
            (counts.get(word) ?? 0) <= Math.max(3, headlines.length * 0.03)
        );
    }
    function weight(words: Iterable<string>) {
        let total = 0;
        for (const word of words) {
            total += weights.get(word) ?? 0;
        }
        return total;
    }
    for (const headline of headlines) {
        headline.weight = weight(headline.words);
    }

    return (index: Index, a: Headline, read: boolean) => {
        if (read && a.hasMedia) {
            return;
        }
        const candidates = new Map<Headline, number>();
        for (const word of a.words) {
            for (const b of index.get(word) ?? []) {
                candidates.set(b, (candidates.get(b) ?? 0) + 1);
            }
        }
        let best: Headline | undefined;
        let highest = 0;
        for (const [b, shared] of candidates) {
            if (shared < 2 && (!a.link || a.link !== b.link)) {
                continue;
            }
            if (Math.abs(a.time - b.time) > STORY_WINDOW) {
                continue;
            }
            const overlap = [...a.words].filter((word) => b.words.has(word));
            const score = weight(overlap) / Math.sqrt(a.weight * b.weight);
            if (
                score > highest &&
                related(a, b, overlap, score, read, distinctive)
            ) {
                best = b;
                highest = score;
            }
        }
        return best;
    };
}

interface Story {
    lead: QueueEntry;
    members: QueueEntry[];
    priority: number;
}

function storyRows({ lead, members }: Story) {
    if (!members.length) {
        return [lead];
    }
    return [lead, ...members].map((row) => ({ ...row, storyId: lead.id }));
}

function group(
    entries: QueueEntry[],
    unread: StoryHeadline[],
    options:
        | { preview: boolean }
        | { read: StoryHeadline[]; now: number; direction: SortDirection },
) {
    const byFeed = "preview" in options;
    const recent = byFeed ? [] : options.read.map(prepare);
    const incoming = new Map(unread.map((item) => [item.id, prepare(item)]));
    const posts = xPostGroups(entries, incoming);
    const match = storyMatcher([...incoming.values(), ...recent]);
    const history: Index = new Map();
    const leads: Index = new Map();
    const commits = new Map<string, Headline>();
    const stories = new Map<number, Story>();
    let skippedLead = false;
    for (const headline of recent) {
        add(history, headline);
    }
    for (const lead of entries) {
        // The first encounter places the group in the queue, but its oldest
        // member always opens the story, even in a newest-first feed.
        const timeline = posts.get(lead.id);
        const first = timeline?.[0] ?? lead;
        if (timeline && stories.has(first.id)) {
            continue;
        }
        const headline = incoming.get(lead.id);
        let covered = false;
        if (headline) {
            const repo = headline.repository;
            const previous = repo
                ? commits.get(repo)
                : match(leads, headline, false);
            const story = previous && stories.get(previous.id);
            if (
                story &&
                (!repo ||
                    Math.abs(lead.sortAt - story.lead.sortAt) <= 24 * HOUR)
            ) {
                // A later report may match an omitted lead more closely.
                // Resolve that feed in full before assigning the report.
                if (skippedLead) {
                    return group(entries, unread, { preview: false });
                }
                story.members.push(lead);
                continue;
            }
            // Once the preview is full, only collect further coverage of
            // its two leads. The full feed has no limit.
            if (byFeed && options.preview && stories.size === 2) {
                skippedLead = true;
                continue;
            }
            // Only leads can accept members. A chain of weak matches cannot
            // join two unrelated stories through a third one.
            if (repo) {
                commits.set(repo, headline);
            }
            add(leads, headline, byFeed);
            covered = history.size > 0 && !!match(history, headline, true);
        }
        // Keep a morning's arrivals on equal footing. After that, yield one
        // place per six hours, retaining the bonus for infrequent publishers.
        const age =
            byFeed || options.direction === "oldest"
                ? 0
                : Math.max(
                      0,
                      options.now - lead.sortAt - lead.order.bonus - 8 * HOUR,
                  );
        const priority =
            stories.size +
            Math.min(48, Math.floor(age / (6 * HOUR))) +
            (covered ? 14 : 0);
        stories.set(first.id, {
            lead: first,
            members: timeline?.slice(1) ?? [],
            priority,
        });
    }
    return [...stories.values()];
}

// Each feed has its own leads, including for commits to the same repository.
// Load their titles in one batch and leave the feed order to the caller.
export function unreadFeedStories(
    feeds: Map<number, QueueEntry[]>,
    load: LoadHeadlines,
    preview: boolean,
    anchorId?: number,
) {
    const candidates = [...feeds].filter(
        ([, rows]) => rows.length > 1 && rows[0]?.order.balanced,
    );
    const stories = new Map<number, QueueEntry[][]>();
    if (!candidates.length) {
        return stories;
    }
    const ids = candidates.flatMap(([, rows]) => rows.map((row) => row.id));
    const { unread } = load(ids);
    const titles = new Map(unread.map((item) => [item.id, item]));
    for (const [feed, rows] of candidates) {
        const headlines = rows
            .map((row) => titles.get(row.id))
            .filter((item) => item !== undefined);
        const linked =
            anchorId !== undefined && rows.some((row) => row.id === anchorId);
        const groups = group(rows, headlines, { preview: preview && !linked });
        stories.set(feed, groups.map(storyRows));
    }
    return stories;
}

// Work in positions relative to the existing folder rotation. A busy source
// yields a few places to a new one, but can never wait indefinitely.
function rank(pending: Story[]) {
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

export function balanceUnread(
    rows: QueueEntry[],
    load: LoadHeadlines,
    direction: SortDirection,
) {
    const head = rows.slice(0, QUEUE_LIMIT);
    const ids = head.filter((row) => row.order.balanced).map((row) => row.id);
    if (!ids.length || head.length < 2) {
        return;
    }
    const { unread, read, now } = load(ids);
    const stories = rank(group(head, unread, { read, now, direction }));
    let position = 0;
    for (const story of stories) {
        for (const row of storyRows(story)) {
            rows[position++] = row;
        }
    }
}
