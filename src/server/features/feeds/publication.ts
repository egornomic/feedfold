import type { FeedEntryDate } from "../../../shared/feed-preview.js";
import type { XPostKind } from "../../../shared/x.js";
import type { YouTubeMedia } from "../../../shared/youtube.js";

export function publicationDate(
    value: string | null | undefined,
): string | null {
    if (!value) {
        return null;
    }
    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? null : new Date(timestamp).toISOString();
}

export interface ParsedArticle extends FeedEntryDate {
    externalId: string;
    title: string;
    url: string | null;
    author: string | null;
    summary: string;
    imageUrl: string | null;
    media?: YouTubeMedia | null;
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

export type FeedUpdate =
    | (FeedResponse & { parsed: ParsedFeed })
    | { httpStatus: 304; etag: string | null; parsed?: never };

export function downloadedSnapshot({
    httpStatus,
    etag,
    ...parsed
}: DownloadedFeed) {
    return { httpStatus, etag, parsed };
}

export function feedResponse({
    status,
    headers,
}: Pick<Response, "status" | "headers">): FeedResponse {
    return { httpStatus: status, etag: headers.get("etag") };
}
