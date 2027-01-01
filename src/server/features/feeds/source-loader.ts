import { nitterConfig, xSubscription } from "../../content/x-links.js";
import { fetchPublic } from "../../network/public.js";
import {
    PublisherClient,
    type PublisherPolicy,
} from "../../network/publisher.js";
import type { QuotaService } from "../../quota.js";
import { FeedReadError, feedHttpError, feedReadError } from "./error.js";
import { parseAndNormalizeFeed } from "./parser.js";
import { FeedRequestDeferred } from "./polling-policy.js";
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

export class FeedSourceLoader {
    constructor(
        private readonly quotas: QuotaService,
        private readonly timeoutMs = 15_000,
        private readonly webFeedService?: WebFeedService,
        private readonly feedFetcher: typeof fetchPublic = fetchPublic,
    ) {
        nitterConfig();
    }

    async load(
        feed: FeedRecord,
        policy: PublisherPolicy,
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

            const publisher = new PublisherClient(
                this.feedFetcher,
                this.quotas,
                policy,
            );
            const xUrl = xSubscription(feed.feedUrl)?.feedUrl;
            if (xUrl) {
                const parsed = await fetchXFeed(
                    xUrl,
                    this.timeoutMs,
                    publisher,
                );
                return {
                    httpStatus: 200,
                    etag: null,
                    parsed,
                };
            }
            const telegram = telegramChannelUrls(feed.feedUrl);
            const sourceUrl = telegram?.previewUrl ?? feed.feedUrl;
            const response = await publisher.read(sourceUrl, {
                accept:
                    "application/atom+xml,application/rss+xml,application/" +
                    "feed+json,application/json;q=0.9,application/" +
                    "xml;q=0.8,text/xml;q=0.8,*/*;q=0.5",
                ...(feed.etag && { headers: { "If-None-Match": feed.etag } }),
                signal: AbortSignal.timeout(this.timeoutMs),
            });
            httpStatus = response.status;
            const metadata = {
                httpStatus,
                etag: response.headers.get("etag"),
            };
            if (httpStatus === 304) {
                return metadata;
            }
            if (!response.ok) {
                throw feedHttpError(httpStatus);
            }

            const { source } = response;
            const parsed = telegram
                ? parseAndNormalizeTelegramFeed(source, telegram.channelUrl)
                : parseAndNormalizeFeed(source, response.url);
            return { ...metadata, parsed };
        } catch (error) {
            if (error instanceof FeedRequestDeferred) {
                throw error;
            }
            throw feedReadError(error, httpStatus);
        }
    }
}
