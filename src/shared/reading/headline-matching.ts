import type { QueueEntry, StoryHeadline } from "./ordering.js";

const HOUR = 3_600_000;
export const STORY_WINDOW = 48 * HOUR;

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
        id: article.id,
        sourceId: article.sourceId,
        hasMedia: article.hasMedia,
        link: article.url?.replace(/\/$/, ""),
        time: article.time,
        repository: github?.[2] === "commit" ? github[1] : undefined,
        words,
        first,
        second,
        numbers: [...words].filter((word) => /\d/.test(word)),
        weight: 0,
    };
}

type Headline = ReturnType<typeof prepare>;

class HeadlineIndex {
    private readonly words = new Map<string, Headline[]>();
    private readonly links = new Map<string, Headline[]>();

    constructor(private readonly scope: "feed" | "library" | "history") {}

    private bucket(index: Map<string, Headline[]>, key: string) {
        let bucket = index.get(key);
        if (!bucket) {
            bucket = [];
            index.set(key, bucket);
        }
        return bucket;
    }

    add(headline: Headline) {
        // A feed can reuse a URL for different issues.
        if (this.scope !== "feed" && headline.link && headline.words.size) {
            this.bucket(this.links, headline.link).push(headline);
        }
        for (const word of headline.words) {
            const bucket = this.bucket(this.words, word);
            // Within one feed dates move in one direction, even in oldest-first order.
            while (
                this.scope === "feed" &&
                bucket[0] &&
                Math.abs(headline.time - bucket[0].time) > STORY_WINDOW
            ) {
                bucket.shift();
            }
            bucket.push(headline);
        }
    }

    private overlaps(a: Headline) {
        // Preserve first encounter order for ties. Cache rejected candidates
        // too, so dates and versions are checked only once per pair.
        const candidates = new Map<Headline, string[] | null>();
        const eligible = this.scope === "history" ? canRepeat : canGroup;
        for (const word of a.words) {
            for (const b of this.words.get(word) ?? []) {
                const shared = candidates.get(b);
                if (shared !== undefined) {
                    shared?.push(word);
                    continue;
                }
                const match =
                    Math.abs(a.time - b.time) <= STORY_WINDOW && eligible(a, b);
                candidates.set(b, match ? [word] : null);
            }
        }
        return candidates;
    }

    match(a: Headline, scores: () => ReturnType<typeof headlineScoring>) {
        const read = this.scope === "history";
        if (!a.words.size || (read && a.hasMedia)) {
            return;
        }
        // A translation may share no words with the original headline.
        const linked =
            a.link &&
            this.links
                .get(a.link)
                ?.find(
                    (b) =>
                        Math.abs(a.time - b.time) <= STORY_WINDOW &&
                        (read ? canRepeat(a, b) : a.sourceId !== b.sourceId),
                );
        if (linked) {
            return linked;
        }
        let best: Headline | undefined;
        let highest = 0;
        for (const [b, overlap] of this.overlaps(a)) {
            if (
                !overlap ||
                overlap.length < (read ? 4 : minimumSharedWords(a, b))
            ) {
                continue;
            }
            const scoring = scores();
            const score =
                scoring.weight(overlap) / Math.sqrt(a.weight * b.weight);
            if (read) {
                if (score >= 0.8) {
                    return b;
                }
                continue;
            }
            if (
                score > highest &&
                related(a, b, overlap, score, scoring.distinctive)
            ) {
                best = b;
                highest = score;
            }
        }
        return best;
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

function canGroup(a: Headline, b: Headline) {
    // Different episode numbers can still be part of the same broadcast.
    if (a.hasMedia && b.hasMedia) {
        return true;
    }
    if (hasNewNumber(a, b) && hasNewNumber(b, a)) {
        return false;
    }
    // A recurring suffix alone ("release date, new trailer") is too weak.
    return (
        a.sourceId !== b.sourceId ||
        a.words.has(b.first) ||
        b.words.has(a.first)
    );
}

function minimumSharedWords(a: Headline, b: Headline) {
    // Only a short headline from another publisher can match on two names.
    if (a.sourceId === b.sourceId || (a.hasMedia && b.hasMedia)) {
        return 3;
    }
    return Math.min(a.words.size, b.words.size) <= 3 ? 2 : 3;
}

function related(
    a: Headline,
    b: Headline,
    shared: string[],
    score: number,
    distinctive: (word: string) => boolean,
) {
    const sameSource = a.sourceId === b.sourceId;
    if (a.hasMedia && b.hasMedia) {
        return score >= 0.45;
    }
    const names = shared.filter(distinctive);
    const specific = names.length >= 2;
    if (sameSource) {
        return score >= (specific ? 0.5 : 0.6);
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

function headlineScoring(headlines: Headline[]) {
    const counts = new Map<string, number>();
    for (const { words } of headlines) {
        for (const word of words) {
            counts.set(word, (counts.get(word) ?? 0) + 1);
        }
    }
    // Weighted cosine on sets of words. Names specific to a story carry more
    // weight than words that occur across many headlines in this queue.
    const weights = new Map<string, number>();
    for (const [word, count] of counts) {
        weights.set(word, Math.log1p(headlines.length / count));
    }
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
    return { weight, distinctive };
}

export function matchHeadlines(
    articles: ReadonlyMap<number, StoryHeadline>,
    scope: "feed" | "library",
    read: StoryHeadline[] = [],
) {
    const incoming = new Map<number, Headline>();
    const recent = read.map(prepare);
    function getHeadline(id: number) {
        const cached = incoming.get(id);
        if (cached) {
            return cached;
        }
        const article = articles.get(id);
        if (!article) {
            return;
        }
        const headline = prepare(article);
        incoming.set(id, headline);
        return headline;
    }
    let scoring: ReturnType<typeof headlineScoring> | undefined;
    function scores() {
        if (!scoring) {
            // A preview often has no plausible match. Once a comparison
            // needs weights, every title still contributes to word frequency.
            for (const id of articles.keys()) {
                getHeadline(id);
            }
            scoring = headlineScoring([...incoming.values(), ...recent]);
        }
        return scoring;
    }
    const leads = new HeadlineIndex(scope);
    const history = new HeadlineIndex("history");
    for (const article of recent) {
        history.add(article);
    }
    const commits = new Map<string, QueueEntry>();
    return {
        alreadyRead(id: number) {
            if (!recent.length) {
                return false;
            }
            const headline = getHeadline(id);
            return !!(headline && history.match(headline, scores));
        },
        findLead(row: QueueEntry) {
            const headline = getHeadline(row.id);
            if (headline?.repository) {
                const lead = commits.get(headline.repository);
                return lead && Math.abs(row.sortAt - lead.sortAt) <= 24 * HOUR
                    ? lead.id
                    : undefined;
            }
            return headline && leads.match(headline, scores)?.id;
        },
        addLead(row: QueueEntry) {
            const headline = getHeadline(row.id);
            if (headline?.repository) {
                commits.set(headline.repository, row);
            } else if (headline) {
                leads.add(headline);
            }
        },
    };
}
