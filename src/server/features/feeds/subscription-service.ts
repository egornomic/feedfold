import assert from "node:assert/strict";
import type {
    FeedInput,
    WebFeedSelectionInput,
} from "../../../shared/api/inputs.js";
import type { Feed } from "../../../shared/types.js";
import { InvalidRequestError } from "../../errors.js";
import type { QuotaService } from "../../quota.js";
import { discoverFeed } from "./discovery.js";
import type { FeedRefreshService } from "./refresh.js";
import type { FeedService } from "./service.js";
import type { FeedClients } from "./source-loader.js";

export class FeedSubscriptionService {
    constructor(
        private readonly feeds: FeedService,
        private readonly refreshQueue: FeedRefreshService,
        private readonly quotas: QuotaService,
        private readonly clients: FeedClients,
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
        const extracted = await this.clients.web.extract(input.webConfig);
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
            this.clients.timeoutMs,
            this.clients.publisher,
            (feedUrl, load) =>
                this.feeds.previewSubscription(userId, feedUrl, load),
        );
    }

    refresh(userId: number, feedIds?: number[]) {
        return this.refreshQueue.request(
            this.feeds.getManualRefreshFeedIds(userId, feedIds),
        );
    }

    analyzeWebPage(userId: number, url: string) {
        return this.clients.web.analyze(userId, url);
    }

    async analyzeWebFeed(userId: number, id: number) {
        const { config, savedSelectionId } = this.feeds.webFeedSelection(
            userId,
            id,
        );
        const analysis = await this.clients.web.analyze(
            userId,
            config.pageUrl,
            config,
        );
        return { ...analysis, savedSelectionId };
    }

    async updateWebFeedSelection(
        userId: number,
        id: number,
        input: WebFeedSelectionInput,
    ) {
        // Skip the download if the editor is already out of date.
        this.feeds.webFeedSelection(userId, id, input.savedSelectionId);
        const extracted = await this.clients.web.extract(input.config);
        return this.feeds.updateWebFeedSelection(
            userId,
            id,
            input,
            extracted.parsed,
        );
    }
}
