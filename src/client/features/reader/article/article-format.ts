import type { Article } from "../../../../shared/types.js";
import { xPostId } from "../../../../shared/x.js";

const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export function articleDate(article: Article): string {
    const value = article.publishedAt ?? article.discoveredAt;
    if (!value) {
        return "No date";
    }
    const date = new Date(value);
    const seconds = Math.round((date.getTime() - Date.now()) / 1000);
    const ranges: Array<[Intl.RelativeTimeFormatUnit, number]> = [
        ["year", 31_536_000],
        ["month", 2_592_000],
        ["week", 604_800],
        ["day", 86_400],
        ["hour", 3_600],
        ["minute", 60],
    ];
    for (const [unit, size] of ranges) {
        if (Math.abs(seconds) >= size) {
            return formatter.format(Math.round(seconds / size), unit);
        }
    }
    return "Just now";
}

export function articleLabel(article: Article): string {
    return (
        article.title.trim() ||
        article.summary.trim() ||
        (article.imageUrl && xPostId(article.url)
            ? "Image post"
            : "Untitled article")
    );
}

export interface StoryGroup {
    lead: Article;
    // Index immediately after the group in the full reading queue.
    end: number;
    articles: Article[];
    hasThumbnails: boolean;
    source: string | null;
    kind: "video" | "commit" | "article" | "post";
}

const storyTime = {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
} as const;
const storyDate = new Intl.DateTimeFormat(undefined, storyTime);
const postDate = new Intl.DateTimeFormat(undefined, {
    ...storyTime,
    second: "2-digit",
});

export function storyTimeLabel(date: string, kind: StoryGroup["kind"]) {
    const format = kind === "post" ? postDate : storyDate;
    return format.format(new Date(date));
}

export function storyLabel({ articles, source, kind }: StoryGroup) {
    return `${articles.length} ${source ? "" : "related "}${kind}s`;
}

function storyKind(rows: Article[]): StoryGroup["kind"] {
    if (rows.every((row) => !row.title && xPostId(row.url))) {
        return "post";
    }
    if (rows.every((row) => row.media)) {
        return "video";
    }
    return rows.every((row) => row.url?.includes("/commit/"))
        ? "commit"
        : "article";
}

// Only adjacent articles share a heading. New deliveries are appended after
// the current reading sequence, even if they cover an earlier story.
export function storyGroups(articles: Article[]) {
    const groups = new Map<number, StoryGroup>();
    let end = 0;
    while (end < articles.length) {
        const start = end;
        const lead = articles[end++];
        if (!lead?.storyId || articles[end]?.storyId !== lead.storyId) {
            continue;
        }
        while (articles[end]?.storyId === lead.storyId) {
            end++;
        }
        const rows = articles.slice(start, end);
        const source = rows.every((row) => row.feedId === lead.feedId)
            ? lead.feedTitle
            : null;
        const kind = storyKind(rows);
        const group: StoryGroup = {
            lead,
            end,
            articles: rows,
            hasThumbnails: rows.some((row) => row.imageUrl),
            source: kind === "post" ? (lead.author ?? source) : source,
            kind,
        };
        for (const row of rows) {
            groups.set(row.id, group);
        }
    }
    return groups;
}

export function sharedListHeading(articles: Article[]): string {
    if (articles.length < 2) {
        return "";
    }
    const heading = articles[0]?.summary.trim().match(/^\S+ • /u)?.[0];
    if (!heading) {
        return "";
    }
    return articles.every(
        ({ title, summary }) =>
            !title.trim() && summary.trim().startsWith(heading),
    )
        ? heading
        : "";
}

export function mediaTypeLabel(article: Article): string | null {
    if (!article.media) {
        return null;
    }
    return article.media.type === "short" ? "Short" : "Video";
}
