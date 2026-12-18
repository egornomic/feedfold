import type { FeedErrorKind } from "../shared/types.js";
import { xFeedUrl } from "../shared/x.js";
import { ApplicationApiError } from "./errors.js";
import {
    FeedRequestDeferred,
    type FeedRequestPolicy,
} from "./features/feeds/polling-policy.js";
import {
    WebFeedError,
    type WebFeedService,
} from "./features/feeds/web/service.js";
import type { FeedRecord, ParsedFeed } from "./features/shared.js";
import { fetchFeed, readFeedResponse, USER_AGENT } from "./feed-http.js";
import { parseAndNormalizeFeed } from "./feed-parser.js";
import {
    parseAndNormalizeTelegramFeed,
    telegramChannelUrls,
} from "./telegram-feed.js";
import { fetchXFeed, nitterBaseUrls, XFeedError } from "./x-feed.js";

export interface LoadedFeedSource {
    httpStatus: number | null;
    etag: string | null;
    lastModified: string | null;
    parsed?: ParsedFeed;
    webMatchCount?: number;
}

export interface FeedSourceLoader {
    load(
        feed: FeedRecord,
        policy: FeedRequestPolicy,
    ): Promise<LoadedFeedSource>;
}

export class FeedSourceError extends Error {
    constructor(
        message: string,
        readonly failure: {
            httpStatus: number | null;
            errorKind: FeedErrorKind;
        },
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = "FeedSourceError";
    }
}

class FeedHttpError extends Error {
    readonly kind: FeedErrorKind;

    constructor(readonly status: number) {
        super(`The feed returned HTTP ${status}.`);
        this.kind = status === 401 || status === 403 ? "inaccessible" : "http";
    }
}

function failureDetails(
    error: unknown,
    sourceKind: FeedRecord["sourceKind"],
    httpStatus: number | null,
): {
    httpStatus: number | null;
    errorKind: FeedErrorKind;
} {
    if (sourceKind === "web" && error instanceof WebFeedError) {
        return {
            httpStatus: error.httpStatus ?? httpStatus,
            errorKind: error.kind,
        };
    }
    if (error instanceof FeedHttpError || error instanceof XFeedError) {
        return { httpStatus: error.status, errorKind: error.kind };
    }
    if (
        error instanceof ApplicationApiError &&
        error.code === "unsupported_content"
    ) {
        return { httpStatus, errorKind: "unsupported_content" };
    }
    if (
        error instanceof DOMException &&
        (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
        return { httpStatus, errorKind: "timeout" };
    }
    return {
        httpStatus,
        errorKind: httpStatus === null ? "network" : "parse",
    };
}

export class DefaultFeedSourceLoader implements FeedSourceLoader {
    constructor(
        private readonly runOutbound: <T>(task: () => Promise<T>) => Promise<T>,
        private readonly timeoutMs = 15_000,
        private readonly webFeedService?: WebFeedService,
        private readonly feedFetcher: typeof fetchFeed = fetchFeed,
    ) {
        nitterBaseUrls();
    }

    async load(
        feed: FeedRecord,
        policy: FeedRequestPolicy,
    ): Promise<LoadedFeedSource> {
        let httpStatus: number | null = null;
        try {
            if (feed.sourceKind === "web") {
                if (!this.webFeedService) {
                    throw new WebFeedError(
                        "Web feed loading is unavailable. Check the server's Chromium setup.",
                        "unsupported_content",
                    );
                }
                const result = await this.webFeedService.extract(
                    feed.webConfig,
                    policy,
                );
                httpStatus = result.httpStatus;
                return {
                    httpStatus: result.httpStatus,
                    etag: null,
                    lastModified: null,
                    parsed: result.parsed,
                    webMatchCount: result.matchCount,
                };
            }

            const xUrl = xFeedUrl(feed.feedUrl, nitterBaseUrls());
            if (xUrl) {
                const parsed = await fetchXFeed(
                    xUrl,
                    this.timeoutMs,
                    (url, options) => this.fetch(url, options, policy),
                );
                return {
                    httpStatus: 200,
                    etag: null,
                    lastModified: null,
                    parsed,
                };
            }
            const telegram = telegramChannelUrls(feed.feedUrl);
            const sourceUrl = telegram?.previewUrl ?? feed.feedUrl;
            const headers = new Headers({
                Accept:
                    "application/atom+xml,application/rss+xml,application/" +
                    "feed+json,application/json;q=0.9,application/" +
                    "xml;q=0.8,text/xml;q=0.8,*/*;q=0.5",
                "User-Agent": USER_AGENT,
            });
            if (feed.etag) {
                headers.set("If-None-Match", feed.etag);
            }
            const response = await this.fetch(
                sourceUrl,
                {
                    headers,
                    redirect: "follow",
                    signal: AbortSignal.timeout(this.timeoutMs),
                },
                policy,
            );
            httpStatus = response.status;
            const metadata = {
                httpStatus,
                etag: response.headers.get("etag"),
                lastModified: response.headers.get("last-modified"),
            };
            if (httpStatus === 304) {
                return metadata;
            }
            if (!response.ok) {
                await response.body?.cancel();
                throw new FeedHttpError(httpStatus);
            }

            const source = await readFeedResponse(response);
            const parsed = telegram
                ? parseAndNormalizeTelegramFeed(source, telegram.channelUrl)
                : parseAndNormalizeFeed(source, response.url || sourceUrl);
            return { ...metadata, parsed };
        } catch (error) {
            if (error instanceof FeedRequestDeferred) {
                throw error;
            }
            const failure = failureDetails(error, feed.sourceKind, httpStatus);
            throw new FeedSourceError(
                (error instanceof Error ? error.message : String(error)).slice(
                    0,
                    500,
                ),
                failure,
                { cause: error },
            );
        }
    }

    private async fetch(
        url: string,
        options: RequestInit,
        policy: FeedRequestPolicy,
    ): Promise<Response> {
        for (let redirects = 0; redirects <= 20; redirects += 1) {
            const response = await this.runOutbound(async () => {
                // Check after waiting for outbound capacity, immediately before every request.
                policy.beforeRequest(url);
                const response = await this.feedFetcher(url, {
                    ...options,
                    redirect: "manual",
                });
                policy.afterResponse(
                    response.url || url,
                    response.status,
                    response.headers.get("retry-after"),
                );
                return response;
            });
            const location = response.headers.get("location");
            if (
                ![301, 302, 303, 307, 308].includes(response.status) ||
                !location
            ) {
                return response;
            }
            await response.body?.cancel();
            url = new URL(location, url).toString();
        }
        throw new Error("The feed redirected too many times.");
    }
}
