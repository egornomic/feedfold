import { xSubscription } from "../../network/nitter.js";
import type {
    PublisherClient,
    PublisherPolicy,
} from "../../network/publisher.js";
import { feedHttpError, feedReadError } from "./error.js";
import { parseAndNormalizeFeed } from "./parser.js";
import { FeedRequestDeferred } from "./polling-policy.js";
import {
    parseAndNormalizeTelegramFeed,
    telegramChannelUrls,
} from "./telegram/feed.js";
import type {
    DownloadedFeed,
    FeedRecord,
    FeedResponse,
    ParsedFeed,
} from "./types.js";
import type { WebFeedService } from "./web/service.js";
import { fetchXFeed } from "./x/feed.js";

export interface LoadedFeedSource extends FeedResponse {
    parsed?: ParsedFeed;
}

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
}: {
    status: number;
    headers: Headers;
}): FeedResponse {
    return { httpStatus: status, etag: headers.get("etag") };
}

export interface FeedClients {
    publisher: PublisherClient;
    web: WebFeedService;
    timeoutMs: number;
}

export async function loadFeedSource(
    clients: FeedClients,
    feed: FeedRecord,
    policy: PublisherPolicy,
): Promise<LoadedFeedSource> {
    let httpStatus: number | null = null;
    try {
        if (feed.sourceKind === "web") {
            const page = await clients.web.extract(feed.webConfig, policy);
            return { ...page, etag: null };
        }

        const publisher = clients.publisher.withPolicy(policy);
        const xUrl = xSubscription(feed.feedUrl)?.feedUrl;
        if (xUrl) {
            return downloadedSnapshot(
                await fetchXFeed(xUrl, clients.timeoutMs, publisher),
            );
        }
        const telegram = telegramChannelUrls(feed.feedUrl);
        const sourceUrl = telegram?.previewUrl ?? feed.feedUrl;
        const response = await publisher.read(sourceUrl, {
            accept:
                "application/atom+xml,application/rss+xml,application/" +
                "feed+json,application/json;q=0.9,application/" +
                "xml;q=0.8,text/xml;q=0.8,*/*;q=0.5",
            ...(feed.etag && { headers: { "If-None-Match": feed.etag } }),
            signal: AbortSignal.timeout(clients.timeoutMs),
        });
        httpStatus = response.status;
        const metadata = feedResponse(response);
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
