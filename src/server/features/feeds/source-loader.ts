import { resolveYouTubeFeed } from "../../../shared/youtube.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import type {
    PublisherClient,
    PublisherPolicy,
} from "../../network/publisher.js";
import { quotaMessage } from "../../quota.js";
import { feedHttpError, feedReadError } from "./error.js";
import { parseAndNormalizeFeed } from "./parser.js";
import { FeedRequestDeferred } from "./polling-policy.js";
import {
    downloadedSnapshot,
    type FeedUpdate,
    feedResponse,
} from "./publication.js";
import type { RefreshSource } from "./source-repository.js";
import {
    parseAndNormalizeTelegramFeed,
    telegramChannelUrls,
} from "./telegram/feed.js";
import type { WebFeedService } from "./web/service.js";
import { fetchXFeed } from "./x/feed.js";
import type { XThreads } from "./x/thread.js";

export interface FeedClients {
    publisher: PublisherClient;
    web: WebFeedService;
    xThreads: XThreads;
    timeoutMs: number;
}

export async function loadFeedSource(
    clients: FeedClients,
    feed: RefreshSource,
    policy: PublisherPolicy,
    xMirrors: XMirrors,
): Promise<FeedUpdate> {
    let httpStatus: number | null = null;
    try {
        if (feed.sourceKind === "web") {
            const page = await clients.web.extract(feed.webConfig, policy);
            return { ...page, etag: null };
        }

        const publisher = clients.publisher.withPolicy(policy);
        const xUrl = xMirrors.timeline(feed.feedUrl)?.feedUrl;
        if (xUrl) {
            return downloadedSnapshot(
                await fetchXFeed(
                    xUrl,
                    clients.timeoutMs,
                    publisher,
                    xMirrors,
                    clients.xThreads,
                ),
            );
        }
        const telegram = telegramChannelUrls(feed.feedUrl);
        const sourceUrl =
            telegram?.previewUrl ??
            resolveYouTubeFeed(feed.feedUrl) ??
            feed.feedUrl;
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
            return { httpStatus, etag: metadata.etag };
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
        if (
            error instanceof FeedRequestDeferred ||
            quotaMessage(error) !== null
        ) {
            throw error;
        }
        throw feedReadError(error, httpStatus);
    }
}
