import type { Article } from "../../../../shared/types.js";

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
    return article.title.trim() || article.summary.trim() || "Untitled article";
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
