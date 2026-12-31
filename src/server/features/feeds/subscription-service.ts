import assert from "node:assert/strict";
import type { FeedInput } from "../../../shared/api/inputs.js";
import type { Feed, WebFeedConfig } from "../../../shared/types.js";
import {
    ApplicationApiError,
    InvalidRequestError,
    requireResource,
} from "../../errors.js";
import type { fetchPublic } from "../../network/public.js";
import type { QuotaService } from "../../quota.js";
import type { FeedRefreshService } from "../refresh/service.js";
import { discoverFeed } from "./discovery.js";
import type { FeedService } from "./service.js";
import type { WebFeedService } from "./web/service.js";

export class FeedSubscriptionService {
    constructor(
        private readonly feeds: FeedService,
        private readonly refreshQueue: FeedRefreshService,
        private readonly quotas: QuotaService,
        private readonly browser?: WebFeedService,
        private readonly discovery?: {
            timeoutMs: number;
            fetcher: typeof fetchPublic;
        },
    ) {}

    async create(userId: number, input: FeedInput): Promise<Feed> {
        if (input.sourceKind === "published") {
            const feed = this.feeds.createFeed(userId, input);
            if (
                feed.paused ||
                feed.deliveryError ||
                !this.feeds.subscriptionNeedsRefresh(feed.id)
            ) {
                return feed;
            }
            this.refreshQueue.request([feed.id]);
            const refreshing = this.feeds.getFeed(userId, feed.id);
            assert(
                refreshing,
                "The new feed is missing after scheduling its refresh",
            );
            return refreshing;
        }

        if (
            new URL(input.feedUrl).href !==
            new URL(input.webConfig.pageUrl).href
        ) {
            throw new InvalidRequestError(
                "This selection belongs to another page. Reload the page and choose again.",
            );
        }
        this.feeds.assertCanCreateFeed(userId, "web");
        const extracted = await this.webFeeds().extract(input.webConfig);
        return this.feeds.createWebFeed(userId, {
            title: input.title ?? extracted.parsed.title,
            folderId: input.folderId ?? null,
            config: input.webConfig,
            parsed: extracted.parsed,
        });
    }

    discoverFeed(userId: number, url: string) {
        this.quotas.consume("feed_discovery", userId);
        return discoverFeed(
            url,
            this.discovery?.timeoutMs,
            this.discovery?.fetcher,
            (task) => this.quotas.runOutbound(task),
            (feedUrl, load) =>
                this.feeds.previewSubscription(userId, feedUrl, load),
        );
    }

    refresh(userId: number, feedIds?: number[]) {
        return this.refreshQueue.request(
            this.feeds.getManualRefreshFeedIds(userId, feedIds),
        );
    }

    private webFeeds(): WebFeedService {
        if (!this.browser) {
            throw new ApplicationApiError(
                503,
                "Web feed loading is unavailable. Check the server's Chromium setup.",
            );
        }
        return this.browser;
    }

    analyzeWebPage(userId: number, url: string) {
        return this.webFeeds().analyze(String(userId), url);
    }

    analyzeWebFeed(userId: number, id: number) {
        const webFeeds = this.webFeeds();
        this.feeds.requireWebFeed(userId, id);
        const config = requireResource(
            this.feeds.getWebFeedConfig(userId, id),
            "Page selection",
        );
        return webFeeds.analyze(String(userId), config.pageUrl, config);
    }

    async updateWebFeedSelection(
        userId: number,
        id: number,
        config: WebFeedConfig,
    ) {
        const webFeeds = this.webFeeds();
        this.feeds.requireWebFeed(userId, id);
        const extracted = await webFeeds.extract(config);
        return requireResource(
            this.feeds.updateWebFeedSelection(
                userId,
                id,
                config,
                extracted.parsed,
            ),
            "Feed",
        );
    }
}
