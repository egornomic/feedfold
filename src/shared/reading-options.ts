export const ARTICLE_ORDERINGS = ["chronological", "balanced"] as const;
export type ArticleOrdering = (typeof ARTICLE_ORDERINGS)[number];
export const DEFAULT_ARTICLE_ORDERING: ArticleOrdering = "balanced";
export const SORT_DIRECTIONS = ["newest", "oldest"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export const MARK_READ_BATCH_SIZE = 1_000;
export const MARK_READ_AGE_DAYS = [1, 2, 3, 7, 14] as const;
export type MarkReadAgeDays = (typeof MARK_READ_AGE_DAYS)[number];

export const ARTICLE_SEARCH_MAX_LENGTH = 300;
export const MAX_ARTICLE_PAGE_SIZE = 500;
