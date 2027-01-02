import type {
    ArticleFilters,
    ArticleQuery,
    MarkReadInput,
} from "../api/reading-inputs.js";
import {
    MAX_ARTICLE_PAGE_SIZE,
    type MarkReadAgeDays,
} from "../reading-options.js";
import type { Article } from "../types.js";

export type ArticleState = ArticleFilters["state"];
export interface OlderArticleQuery extends ArticleFilters {
    olderThan: string;
}

// An empty selection is already up to date. A different nonempty selection
// needs a new confirmation before the reader loses any unread items.
export function markReadConflict(input: MarkReadInput, matches: number) {
    return "confirmedCount" in input &&
        matches > 0 &&
        matches !== input.confirmedCount
        ? "The number of matching unread articles changed. Try again."
        : null;
}

export function markReadCutoff(days: MarkReadAgeDays): string {
    return new Date(Date.now() - days * 86_400_000).toISOString();
}

export function articleMatchesState(
    article: Article,
    state: ArticleState,
): boolean {
    if (state === "hidden") {
        return Boolean(article.hiddenByRuleIds);
    }
    if (state === "unread") {
        return !article.isRead;
    }
    if (state === "read") {
        return article.isRead;
    }
    if (state === "saved") {
        return article.isSaved;
    }
    return true;
}

// Opening a single feed in Grouped view shows its complete reading queue.
export function groupsByFeed({ groupBy, feedId }: ArticleQuery) {
    return groupBy === "feed" && feedId === undefined;
}

export function articlePageSize({ limit = 200 }: ArticleQuery) {
    return Math.max(1, Math.min(limit, MAX_ARTICLE_PAGE_SIZE));
}
