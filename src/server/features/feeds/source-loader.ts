import { nitterConfig, xSubscription } from "../../content/x-links.js";
import { fetchPublic } from "../../network/public.js";
import { readFeedResponse, USER_AGENT } from "../../network/response.js";
import { FeedReadError, feedHttpError, feedReadError } from "./error.js";
import { parseAndNormalizeFeed } from "./parser.js";
import {
    FeedRequestDeferred,
    type FeedRequestPolicy,
} from "./polling-policy.js";
import {
    parseAndNormalizeTelegramFeed,
    telegramChannelUrls,
} from "./telegram/feed.js";
import type { FeedRecord, ParsedFeed } from "./types.js";
import type { WebFeedService } from "./web/service.js";
import { fetchXFeed } from "./x/feed.js";

export interface LoadedFeedSource {
    httpStatus: number | null;
    etag: string | null;
    parsed?: ParsedFeed;
    webMatchCount?: number;
}

export interface FeedSourceLoader {
    load(
        feed: FeedRecord,
        policy: FeedRequestPolicy,
    ): Promise<LoadedFeedSource>;
}

export class DefaultFeedSourceLoader implements FeedSourceLoader {
    constructor(
        private readonly runOutbound: <T>(task: () => Promise<T>) => Promise<T>,
        private readonly timeoutMs = 15_000,
        private readonly webFeedService?: WebFeedService,
        private readonly feedFetcher: typeof fetchPublic = fetchPublic,
    ) {
        nitterConfig();
    }

    async load(
        feed: FeedRecord,
        policy: FeedRequestPolicy,
    ): Promise<LoadedFeedSource> {
        let httpStatus: number | null = null;
        try {
            if (feed.sourceKind === "web") {
                if (!this.webFeedService) {
                    throw new FeedReadError(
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
                    parsed: result.parsed,
                    webMatchCount: result.matchCount,
                };
            }

            const xUrl = xSubscription(feed.feedUrl)?.feedUrl;
            if (xUrl) {
                const parsed = await fetchXFeed(
                    xUrl,
                    this.timeoutMs,
                    (url, options) => this.fetch(url, options, policy),
                );
                return {
                    httpStatus: 200,
                    etag: null,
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
            };
            if (httpStatus === 304) {
                return metadata;
            }
            if (!response.ok) {
                await response.body?.cancel();
                throw feedHttpError(httpStatus);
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
            throw feedReadError(error, httpStatus);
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
