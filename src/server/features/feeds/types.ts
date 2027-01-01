import type {
    ArticleMedia,
    FeedEntryDate,
    WebFeedConfig,
} from "../../../shared/types.js";
import type { XPostKind } from "../../../shared/x.js";

export type FeedRecord = {
    id: number;
    feedUrl: string;
    etag: string | null;
} & (
    | { sourceKind: "published"; webConfig: null }
    | { sourceKind: "web"; webConfig: WebFeedConfig }
);

export type RefreshCandidate = FeedRecord & { feedIds: number[] };

export interface ParsedArticle extends FeedEntryDate {
    externalId: string;
    title: string;
    url: string | null;
    author: string | null;
    summary: string;
    imageUrl: string | null;
    media?: ArticleMedia | null;
    xPostKind?: XPostKind;
    xQuotedId?: string | null;
    xThreadId?: string | null;
    feedContentHtml: string | null;
}

export interface PublisherHints {
    ttl?: number;
    skipHours?: number[];
    skipDays?: string[];
}

export interface ParsedFeed extends PublisherHints {
    title: string;
    siteUrl: string | null;
    articles: ParsedArticle[];
}

export interface WebFeedExtraction {
    parsed: ParsedFeed;
    httpStatus: number;
}

export interface FeedResponse {
    httpStatus: number;
    etag: string | null;
}

export type DownloadedFeed = ParsedFeed & FeedResponse;
