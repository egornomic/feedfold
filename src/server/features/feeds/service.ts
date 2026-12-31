import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type {
    FeedUpdateInput,
    PublishedFeedInput,
} from "../../../shared/api/inputs.js";
import type { Feed, WebFeedConfig } from "../../../shared/types.js";
import { InvalidRequestError, OperationForbiddenError } from "../../errors.js";
import type { QuotaService } from "../../quota.js";
import type { ServicePolicy } from "../../service-policy.js";
import type { FeedCounts } from "../articles/counts.js";
import type { FolderRepository } from "../folders/repository.js";
import type { RuleRepository } from "../rules/repository.js";
import type { ParsedFeed, RefreshCandidate } from "../shared.js";
import {
    FeedIngestionService,
    type SuccessfulFeedRefresh,
} from "./ingestion-service.js";
import { FeedPollingPolicy } from "./polling-policy.js";
import type { FeedRepository } from "./repository.js";

export class FeedService {
    private readonly ingestion: FeedIngestionService;
    private readonly xPreviews = new Map<
        number,
        { feedUrl: string; parsed: ParsedFeed; expiresAt: number }
    >();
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

    assertCanCreateFeed(
        userId: number,
        sourceKind: Feed["sourceKind"] = "published",
    ): void {
        const limit = this.servicePolicy.maxFeedsPerAccount;
        if (limit !== null && this.repository.countFeeds(userId) >= limit) {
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

    // Two consecutive requests for the same X profile can return different
    // timelines. Keep the last preview per reader briefly for the first import.
    async previewXFeed(
        userId: number,
        feedUrl: string,
        load: () => Promise<ParsedFeed>,
    ) {
        const shared = this.repository.publishedSnapshot(feedUrl);
        if (shared) {
            return shared;
        }
        const parsed = await load();
        const oldest = this.xPreviews.keys().next().value;
        if (oldest !== undefined && this.xPreviews.size >= 8) {
            this.xPreviews.delete(oldest);
        }
        this.xPreviews.set(userId, {
            feedUrl,
            parsed,
            expiresAt: Date.now() + 2 * 60_000,
        });
        return parsed;
    }

    createFeed(userId: number, input: PublishedFeedInput): Feed {
        return this.sqlite.transaction(() => {
            this.assertCanCreateFeed(userId);
            const { id, sourceId } = this.repository.createFeed(userId, input);
            if (!input.paused) {
                const preview = this.xPreviews.get(userId);
                if (
                    preview?.feedUrl === input.feedUrl &&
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
                this.xPreviews.delete(userId);
            }
            const feed = this.repository.getFeed(userId, id);
            assert(feed, "The new feed is missing");
            return feed;
        })();
    }

    createWebFeed(
        userId: number,
        input: {
            title: string;
            pageUrl: string;
            folderId: number | null;
            config: WebFeedConfig;
            parsed: ParsedFeed;
        },
    ): Feed {
        this.folders.assertFolderExists(userId, input.folderId);
        if (input.parsed.articles.length === 0) {
            throw new Error(
                "This selection does not match any entries. Choose another entry group.",
            );
        }
        const pageUrl = new URL(input.pageUrl).toString();
        const config = {
            ...input.config,
            pageUrl: new URL(input.config.pageUrl).toString(),
        };
        if (config.pageUrl !== pageUrl) {
            throw new Error(
                "This selection belongs to another page. Reload the page and choose again.",
            );
        }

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
            throw new Error(
                "Choose a web feed before editing a page selection.",
            );
        }
        if (parsed.articles.length === 0) {
            throw new Error(
                "This selection does not match any entries. Choose another entry group.",
            );
        }
        const config = {
            ...configInput,
            pageUrl: new URL(configInput.pageUrl).toString(),
        };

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
            if (
                input.feedUrl !== undefined &&
                new URL(input.feedUrl).href !== existing.feedUrl &&
                this.sqlite
                    .prepare(
                        "SELECT 1 FROM youtube_feeds WHERE user_id = ? AND feed_id = ?",
                    )
                    .get(userId, id)
            ) {
                throw new InvalidRequestError(
                    "A synced YouTube feed must keep its channel URL. Add " +
                        "a separate feed for another source.",
                );
            }
            const resumedSource = this.repository.updateFeed(
                userId,
                existing,
                input,
            );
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
