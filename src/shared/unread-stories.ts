import type { ArticleQuery } from "./api/inputs.js";
import type {
    QueueEntry,
    ReadingOrder,
    StoryHeadline,
} from "./article-ordering.js";
import { groupsByFeed } from "./article-query.js";
import type { SortDirection } from "./reading-options.js";
import { xPostId } from "./x.js";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const STORY_WINDOW = 48 * HOUR;
const QUEUE_LIMIT = 1_000;
const LOOKAHEAD = 16;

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

function acceptsPost(group: QueueEntry[], row: QueueEntry) {
    const first = group[0];
    return first && row.sortAt - first.sortAt <= 30 * MINUTE;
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

class HeadlineIndex {
    readonly words = new Map<string, Headline[]>();
    readonly links = new Map<string, Headline[]>();
    add(headline: Headline, sorted = false) {
        // A feed can reuse a URL for different issues. Only compare links
        // between publishers, never within the single-feed view.
        if (!sorted && headline.link && headline.words.size) {
            const links = this.links.get(headline.link);
            if (links) {
                links.push(headline);
            } else {
                this.links.set(headline.link, [headline]);
            }
        }
        for (const word of headline.words) {
            const bucket = this.words.get(word);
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
                this.words.set(word, [headline]);
            }
        }
    }
}

function hasNewNumber(a: Headline, b: Headline) {
    return a.numbers.some((word) => !b.words.has(word));
}

// A series, a new version or a new broadcast is not a repeat.
function canRepeat(a: Headline, b: Headline) {
    return (
        a.sourceId !== b.sourceId &&
        !b.hasMedia &&
        !hasNewNumber(a, b) &&
        !hasNewNumber(b, a)
    );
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
    if (read) {
        return shared.length >= 4 && score >= 0.8;
    }
    if (a.hasMedia && b.hasMedia) {
        return shared.length >= 3 && score >= 0.45;
    }
    if (hasNewNumber(a, b) && hasNewNumber(b, a)) {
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

    return (index: HeadlineIndex, a: Headline, read: boolean) => {
        if (!a.words.size || (read && a.hasMedia)) {
            return;
        }
        // A translation may share no words with the original headline.
        if (a.link) {
            for (const b of index.links.get(a.link) ?? []) {
                if (
                    a.sourceId !== b.sourceId &&
                    Math.abs(a.time - b.time) <= STORY_WINDOW &&
                    (!read || canRepeat(a, b))
                ) {
                    return b;
                }
            }
        }
        // Gather the intersection once, in title order, for every possible match.
        const candidates = new Map<Headline, string[]>();
        for (const word of a.words) {
            for (const b of index.words.get(word) ?? []) {
                const words = candidates.get(b);
                if (words) {
                    words.push(word);
                } else if (Math.abs(a.time - b.time) <= STORY_WINDOW) {
                    candidates.set(b, [word]);
                }
            }
        }
        let best: Headline | undefined;
        let highest = 0;
        for (const [b, overlap] of candidates) {
            if (overlap.length < 2 || (read && !canRepeat(a, b))) {
                continue;
            }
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

type Ranking = {
    read: StoryHeadline[];
    now: number;
    direction: SortDirection;
    groupRelatedArticles: boolean;
};

function group(
    entries: QueueEntry[],
    incoming: Map<number, Headline>,
    options: { preview: boolean } | Ranking,
) {
    const byFeed = "preview" in options;
    const recent = byFeed ? [] : options.read.map(prepare);
    const match = storyMatcher([
        ...entries.flatMap((row) => incoming.get(row.id) ?? []),
        ...recent,
    ]);
    const history = new HeadlineIndex();
    for (const headline of recent) {
        history.add(headline);
    }

    function priority(row: QueueEntry, index: number) {
        if (byFeed) {
            return index;
        }
        // Keep a morning's arrivals on equal footing. After that, yield one
        // place per six hours, retaining the bonus for infrequent publishers.
        const age =
            options.direction === "oldest"
                ? 0
                : Math.max(
                      0,
                      options.now - row.sortAt - row.order.bonus - 8 * HOUR,
                  );
        const headline = incoming.get(row.id);
        const covered =
            headline && history.words.size && match(history, headline, true);
        return (
            index +
            Math.min(48, Math.floor(age / (6 * HOUR))) +
            (covered ? 14 : 0)
        );
    }

    if (!byFeed && !options.groupRelatedArticles) {
        return entries.map((lead, index) => ({
            lead,
            members: [],
            priority: priority(lead, index),
        }));
    }

    const posts = xPostGroups(entries, incoming);
    const leads = new HeadlineIndex();
    const commits = new Map<string, Story>();
    const stories = new Map<number, Story>();

    function findStory(row: QueueEntry) {
        const headline = incoming.get(row.id);
        if (!headline) {
            return;
        }
        if (headline.repository) {
            const story = commits.get(headline.repository);
            return story &&
                Math.abs(row.sortAt - story.lead.sortAt) <= 24 * HOUR
                ? story
                : undefined;
        }
        const lead = match(leads, headline, false);
        return lead && stories.get(lead.id);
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
        const headline = incoming.get(row.id);
        const story = {
            lead,
            members: timeline?.slice(1) ?? [],
            priority: priority(row, stories.size),
        };
        stories.set(lead.id, story);
        // Only leads accept members. A chain of weak matches cannot bridge two stories.
        if (headline?.repository) {
            commits.set(headline.repository, story);
        } else if (headline) {
            leads.add(headline, byFeed);
        }
        if (byFeed && options.preview && stories.size === 2) {
            // Stop after the last possible match for either preview. Keep
            // intervening leads in play: one may be a better match.
            end =
                entries.findLastIndex(
                    (candidate, i) => i === index || !!findStory(candidate),
                ) + 1;
        }
    }
    return [...stories.values()];
}

function headlines(rows: StoryHeadline[]) {
    return new Map(rows.map((item) => [item.id, prepare(item)]));
}

function pair<T>(items: T[], linked: T | undefined) {
    const result = items.slice(0, 2);
    if (linked !== undefined && linked !== result[0]) {
        result[1] = linked;
    }
    return result;
}

// Order stays local to each feed. Only the overview limits the number of
// stories, and a direct link reserves one slot for its entire story.
export function feedHeadlines(
    feeds: QueueEntry[][],
    query: ArticleQuery,
    load: ReadingOrder["loadHeadlines"] | undefined,
) {
    const preview = groupsByFeed(query);
    const canGroup = (rows: QueueEntry[]) =>
        load && rows.length > 1 && rows[0]?.order.balanced;
    const ids = feeds
        .filter(canGroup)
        .flatMap((rows) => rows.map((row) => row.id));
    const incoming = headlines(load && ids.length ? load(ids) : []);
    const { anchorId } = query;
    return feeds.flatMap((rows) => {
        const linked =
            preview && anchorId !== undefined
                ? rows.find((row) => row.id === anchorId)
                : undefined;
        if (!canGroup(rows)) {
            return preview ? pair(rows, linked) : rows;
        }
        const stories = group(rows, incoming, { preview: preview && !linked });
        const anchor =
            linked &&
            stories.find(
                ({ lead, members }) =>
                    lead === linked || members.includes(linked),
            );
        return (preview ? pair(stories, anchor) : stories).flatMap(storyRows);
    });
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

export function balanceUnread(rows: QueueEntry[], order: ReadingOrder) {
    const head = rows.slice(0, QUEUE_LIMIT);
    const ids = head.filter((row) => row.order.balanced).map((row) => row.id);
    if (!ids.length || head.length < 2) {
        return;
    }
    const history = order.recentReads();
    const incoming =
        order.groupRelatedArticles || history.read.length
            ? order.loadHeadlines(ids)
            : [];
    const stories = group(head, headlines(incoming), {
        ...history,
        direction: order.direction,
        groupRelatedArticles: order.groupRelatedArticles,
    });
    rows.splice(0, head.length, ...rank(stories).flatMap(storyRows));
}
