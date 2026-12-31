import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type { FeedUpdateInput } from "../../../shared/api/inputs.js";
import { channelKey, feedSourceKey } from "../../../shared/feed-identity.js";
import type { Feed, WebFeedConfig } from "../../../shared/types.js";
import { BoundedMap } from "../../bounded-map.js";
import { xSubscription } from "../../content/x-links.js";
import {
    ApplicationApiError,
    InvalidRequestError,
    OperationForbiddenError,
} from "../../errors.js";
import type { QuotaService } from "../../quota.js";
import type { ServicePolicy } from "../../service-policy.js";
import type { FeedCounts } from "../articles/counts.js";
import type { FolderRepository } from "../folders/repository.js";
import type { RuleRepository } from "../rules/repository.js";
import {
    FeedIngestionService,
    type SuccessfulFeedRefresh,
} from "./ingestion-service.js";
import { FeedPollingPolicy } from "./polling-policy.js";
import type {
    FeedRepository,
    NewSubscription,
    WebSubscription,
} from "./repository.js";
import type { ParsedFeed, RefreshCandidate } from "./types.js";

export function publishedFeedUrl(value: string) {
    const url = new URL(value);
    return xSubscription(url)?.feedUrl ?? url.href;
}

function webSelection(
    config: WebFeedConfig,
    parsed: ParsedFeed,
): WebFeedConfig {
    if (parsed.articles.length === 0) {
        throw new InvalidRequestError(
            "This selection does not match any entries. Choose another entry group.",
        );
    }
    return { ...config, pageUrl: new URL(config.pageUrl).href };
}

export class FeedService {
    private readonly ingestion: FeedIngestionService;
    private readonly previews = new BoundedMap<
        number,
        { feedUrl: string; parsed: ParsedFeed; expiresAt: number }
    >(8);
    readonly polling: FeedPollingPolicy;

    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly repository: FeedRepository,
        private readonly folders: FolderRepository,
        private readonly rules: RuleRepository,
        private readonly servicePolicy: ServicePolicy,
        private readonly quotas: QuotaService,
    ) {
        this.polling = new FeedPollingPolicy(sqlite);
        this.ingestion = new FeedIngestionService(
            sqlite,
            repository,
            rules,
            this.quotas,
        );
    }

    listFeeds(userId: number, counts?: FeedCounts): Feed[] {
        return this.repository.listFeeds(userId, counts);
    }

    getFeed(userId: number, id: number): Feed | null {
        return this.repository.getFeed(userId, id);
    }

    publishedFeedIds(userId: number): Map<string, number> {
        return new Map(
            this.repository
                .publishedSubscriptions(userId)
                .map(({ id, feedUrl }) => [
                    feedSourceKey(publishedFeedUrl(feedUrl)),
                    id,
                ]),
        );
    }

    private assertNewChannel(userId: number, feedUrl: string) {
        const key = channelKey(feedUrl);
        if (key && this.publishedFeedIds(userId).has(key)) {
            throw new ApplicationApiError(409, "This item already exists.");
        }
    }

    exceededFeedLimit(userId: number, additions: number): number | null {
        const limit = this.servicePolicy.maxFeedsPerAccount;
        return limit !== null &&
            this.repository.countFeeds(userId) + additions > limit
            ? limit
            : null;
    }

    assertCanCreateFeed(
        userId: number,
        sourceKind: Feed["sourceKind"] = "published",
    ): void {
        const limit = this.exceededFeedLimit(userId, 1);
        if (limit !== null) {
            throw new InvalidRequestError(
                `This account can subscribe to up to ${limit} feeds.`,
            );
        }
        const webLimit = this.servicePolicy.maxWebFeedsPerAccount;
        if (
            sourceKind === "web" &&
            webLimit !== null &&
            this.repository.countFeeds(userId, "web") >= webLimit
        ) {
            throw new InvalidRequestError(
                `This account can subscribe to up to ${webLimit} web feeds.`,
            );
        }
    }

    refreshQueueLimit(): number | null {
        return this.servicePolicy.maxPendingRefreshes;
    }

    getManualRefreshFeedIds(userId: number, requestedIds?: number[]): number[] {
        if (!this.servicePolicy.manualRefresh) {
            throw new OperationForbiddenError("Manual refresh is unavailable.");
        }
        const feeds = this.repository.getUserRefreshFeeds(userId, requestedIds);
        if (feeds.some((feed) => feed.paused)) {
            throw new InvalidRequestError(
                "Resume paused feeds before refreshing them.",
            );
        }
        return feeds.map((feed) => feed.id);
    }

    runOutbound<T>(task: () => Promise<T>): Promise<T> {
        return this.quotas.runOutbound(task);
    }

    // Preview the snapshot the reader will receive. For a new source, keep
    // the timeline briefly so the first import doesn't need a second fetch.
    async previewSubscription(
        userId: number,
        feedUrl: string,
        load: () => Promise<ParsedFeed>,
    ) {
        const shared = this.repository.publishedSnapshot(feedUrl);
        if (shared) {
            return shared;
        }
        const parsed = await load();
        this.previews.set(userId, {
            feedUrl,
            parsed,
            expiresAt: Date.now() + 2 * 60_000,
        });
        return parsed;
    }

    createFeed(userId: number, input: NewSubscription): Feed {
        return this.sqlite.transaction(() => {
            this.assertCanCreateFeed(userId);
            const feedUrl = publishedFeedUrl(input.feedUrl);
            // Imports and sync already compare the entire batch in one pass.
            if (!input.importedFrom) {
                this.assertNewChannel(userId, feedUrl);
            }
            const { id, sourceId } = this.repository.createFeed(userId, {
                ...input,
                feedUrl,
            });
            if (!input.paused) {
                const preview = this.previews.get(userId);
                if (
                    preview?.feedUrl === feedUrl &&
                    preview.expiresAt > Date.now() &&
                    !this.repository.hasSnapshot(sourceId)
                ) {
                    this.ingestion.completeRefresh(sourceId, {
                        parsed: preview.parsed,
                        httpStatus: 200,
                        etag: null,
                    });
                } else {
                    this.ingestion.deliverSnapshot(userId, id, sourceId);
                }
                this.previews.delete(userId);
            }
            const feed = this.repository.getFeed(userId, id);
            assert(feed, "The new feed is missing");
            return feed;
        })();
    }

    createWebFeed(userId: number, input: WebSubscription): Feed {
        this.folders.assertFolderExists(userId, input.folderId);
        const config = webSelection(input.config, input.parsed);

        // Serialize the lookup and creation of a shared page selection.
        return this.sqlite
            .transaction(() => {
                this.assertCanCreateFeed(userId, "web");
                const { id, sourceId } = this.repository.createWebFeedRecord(
                    userId,
                    { ...input, config },
                );
                this.ingestion.completeRefresh(sourceId, {
                    httpStatus: 200,
                    etag: null,
                    parsed: input.parsed,
                    webMatchCount: input.parsed.articles.length,
                });
                const feed = this.repository.getFeed(userId, id);
                assert(feed, "The new web feed is missing");
                return feed;
            })
            .immediate();
    }

    updateWebFeedSelection(
        userId: number,
        id: number,
        configInput: WebFeedConfig,
        parsed: ParsedFeed,
    ): Feed | null {
        const existing = this.repository.getFeed(userId, id);
        if (!existing) {
            return null;
        }
        if (existing.sourceKind !== "web") {
            throw new InvalidRequestError(
                "Choose a web feed before editing a page selection.",
            );
        }
        const config = webSelection(configInput, parsed);

        return this.sqlite
            .transaction(() => {
                const sourceId = this.repository.updateWebFeedSelectionRecord(
                    userId,
                    id,
                    config,
                    parsed,
                );
                this.ingestion.completeRefresh(sourceId, {
                    httpStatus: 200,
                    etag: null,
                    parsed,
                    webMatchCount: parsed.articles.length,
                });
                return this.repository.getFeed(userId, id);
            })
            .immediate();
    }

    private updatedUrl(userId: number, feed: Feed, address?: string): string {
        if (address === undefined) {
            return feed.feedUrl;
        }
        if (feed.sourceKind === "web") {
            if (new URL(address).href !== feed.feedUrl) {
                throw new InvalidRequestError(
                    "To change a web feed URL, edit its page selection.",
                );
            }
            return feed.feedUrl;
        }
        const url = publishedFeedUrl(address);
        if (feedSourceKey(url) === feedSourceKey(feed.feedUrl)) {
            return feed.feedUrl;
        }
        if (this.repository.isSyncedChannel(userId, feed.id)) {
            throw new InvalidRequestError(
                "A synced YouTube feed must keep its channel URL. Add " +
                    "a separate feed for another source.",
            );
        }
        this.assertNewChannel(userId, url);
        return url;
    }

    updateFeed(
        userId: number,
        id: number,
        input: FeedUpdateInput,
    ): Feed | null {
        return this.sqlite.transaction(() => {
            const existing = this.repository.getFeed(userId, id);
            if (!existing) {
                return null;
            }
            const feedUrl = this.updatedUrl(userId, existing, input.feedUrl);
            const resumedSource = this.repository.updateFeed(userId, existing, {
                ...input,
                feedUrl,
            });
            if (
                input.folderId !== undefined &&
                input.folderId !== existing.folderId
            ) {
                this.rules.recomputeFolderRules(userId, id);
            }
            if (resumedSource !== null) {
                this.ingestion.deliverSnapshot(userId, id, resumedSource);
            }
            return this.repository.getFeed(userId, id);
        })();
    }

    deleteFeed(userId: number, id: number): boolean {
        return this.repository.deleteFeed(userId, id);
    }

    getWebFeedConfig(userId: number, id: number): WebFeedConfig | null {
        return this.repository.getWebFeedConfig(userId, id);
    }

    getRefreshCandidates(ids: number[]): RefreshCandidate[] {
        return this.repository.getRefreshCandidates(ids);
    }

    sourceIdForFeed(feedId: number): number {
        return this.repository.sourceIdForFeed(feedId);
    }

    subscriptionNeedsRefresh(feedId: number): boolean {
        return this.repository.subscriptionNeedsRefresh(feedId);
    }

    getDueFeedIds(at?: string): number[] {
        return this.repository.getDueFeedIds(at);
    }

    claimRefresh(sourceId: number): string | null {
        return this.repository.claimRefresh(sourceId);
    }

    isCurrentRefresh(sourceId: number, refreshId: string): boolean {
        return this.repository.isCurrentRefresh(sourceId, refreshId);
    }

    readersForRefresh(
        sourceId: number,
        changed: ReadonlySet<number> | null,
    ): number[] {
        return this.repository.readersForRefresh(sourceId, changed);
    }

    completeSourceRefresh(
        sourceId: number,
        input: SuccessfulFeedRefresh,
    ): ReadonlySet<number> | null {
        return this.ingestion.completeRefresh(sourceId, input);
    }

    failSourceRefresh(
        sourceId: number,
        input: Parameters<FeedRepository["markFeedFailure"]>[1],
    ): void {
        this.repository.markFeedFailure(sourceId, input);
    }

    listOpmlFeeds(userId: number): Array<{
        title: string;
        feedUrl: string;
        siteUrl: string | null;
        folderId: number | null;
    }> {
        return this.repository.listOpmlFeeds(userId);
    }
}
