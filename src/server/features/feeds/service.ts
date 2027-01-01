import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type {
    FeedUpdateInput,
    PublishedFeedInput,
    WebFeedSelectionInput,
} from "../../../shared/api/inputs.js";
import { channelKey, feedSourceKey } from "../../../shared/feed-identity.js";
import { WEB_SELECTION_CHANGED } from "../../../shared/feed-preview.js";
import type { Feed, WebFeedConfig } from "../../../shared/types.js";
import { BoundedMap } from "../../bounded-map.js";
import {
    ApplicationApiError,
    InvalidRequestError,
    OperationForbiddenError,
    requireResource,
} from "../../errors.js";
import { xSubscription } from "../../network/nitter.js";
import type { FeedCounts } from "../../queries/counts.js";
import type { ServicePolicy } from "../../service-policy.js";
import { writeTransaction } from "../../sqlite.js";
import type { FolderRepository } from "../folders/repository.js";
import type { FeedIngestionService } from "./ingestion-service.js";
import { publishedSnapshot, selectFeeds } from "./queries.js";
import type {
    FeedRepository,
    ImportSource,
    NewSubscription,
    WebSubscription,
} from "./repository.js";
import type { FeedSourceRepository } from "./source-repository.js";
import type { ParsedFeed } from "./types.js";
import { webSelectionId } from "./web/selection.js";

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
    private readonly previews = new BoundedMap<
        number,
        { feedUrl: string; parsed: ParsedFeed; expiresAt: number }
    >(8);

    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly repository: FeedRepository,
        private readonly folders: FolderRepository,
        private readonly servicePolicy: ServicePolicy,
        private readonly sources: FeedSourceRepository,
        private readonly ingestion: FeedIngestionService,
    ) {}

    listFeeds(userId: number, counts?: FeedCounts): Feed[] {
        return selectFeeds(this.sqlite, userId, undefined, counts);
    }

    getFeed(userId: number, id: number): Feed | null {
        return selectFeeds(this.sqlite, userId, id)[0] ?? null;
    }

    publishedFeedIds(userId: number): Map<string, number> {
        return new Map(
            this.repository
                .publishedFeedAddresses(userId)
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

    // Preview the snapshot the reader will receive. For a new source, keep
    // the timeline briefly so the first import doesn't need a second fetch.
    async previewSubscription(
        userId: number,
        feedUrl: string,
        load: () => Promise<ParsedFeed>,
    ) {
        const shared = publishedSnapshot(this.sqlite, feedUrl);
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

    createFeed(userId: number, input: PublishedFeedInput): Feed {
        return writeTransaction(this.sqlite, () => {
            const feedUrl = publishedFeedUrl(input.feedUrl);
            this.assertNewChannel(userId, feedUrl);
            const id = this.subscribe(userId, { ...input, feedUrl });
            const feed = this.getFeed(userId, id);
            assert(feed, "The new feed is missing");
            return feed;
        });
    }

    // OPML and YouTube compare the entire batch by canonical URL before
    // inserting subscriptions. Only the IDs are needed for the next step.
    importFeed(
        userId: number,
        input: PublishedFeedInput & { importedFrom: ImportSource },
    ): number {
        return writeTransaction(this.sqlite, () =>
            this.subscribe(userId, input),
        );
    }

    private subscribe(userId: number, input: NewSubscription) {
        this.assertCanCreateFeed(userId);
        this.folders.assertFolderExists(userId, input.folderId);
        const { id, sourceId } = this.repository.createFeed(userId, input);
        if (!input.paused) {
            const preview = this.previews.get(userId);
            if (
                preview?.feedUrl === input.feedUrl &&
                preview.expiresAt > Date.now() &&
                !this.sources.hasSnapshot(sourceId)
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
        return id;
    }

    createWebFeed(userId: number, input: WebSubscription): Feed {
        const config = webSelection(input.config, input.parsed);

        // Serialize the lookup and creation of a shared page selection.
        return writeTransaction(this.sqlite, () => {
            this.assertCanCreateFeed(userId, "web");
            this.folders.assertFolderExists(userId, input.folderId);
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
            const feed = this.getFeed(userId, id);
            assert(feed, "The new web feed is missing");
            return feed;
        });
    }

    webFeedSelection(userId: number, id: number, expectedId?: string) {
        const { config } = requireResource(
            this.repository.webFeedConfig(userId, id),
            "Feed",
        );
        if (config === null) {
            throw new InvalidRequestError(
                "Choose a web feed before editing a page selection.",
            );
        }
        const savedSelectionId = webSelectionId(config);
        if (expectedId !== undefined && expectedId !== savedSelectionId) {
            throw new ApplicationApiError(409, WEB_SELECTION_CHANGED);
        }
        return {
            config: JSON.parse(config) as WebFeedConfig,
            savedSelectionId,
        };
    }

    updateWebFeedSelection(
        userId: number,
        id: number,
        input: WebFeedSelectionInput,
        parsed: ParsedFeed,
    ): Feed {
        const config = webSelection(input.config, parsed);
        return writeTransaction(this.sqlite, () => {
            // Another tab can repair or delete the subscription during the download.
            this.webFeedSelection(userId, id, input.savedSelectionId);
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
            return requireResource(this.getFeed(userId, id), "Feed");
        });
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
        return writeTransaction(this.sqlite, () => {
            const existing = this.getFeed(userId, id);
            if (!existing) {
                return null;
            }
            const feedUrl = this.updatedUrl(userId, existing, input.feedUrl);
            this.folders.assertFolderExists(userId, input.folderId);
            const resumedSource = this.repository.updateFeed(userId, existing, {
                ...input,
                feedUrl,
            });
            if (
                input.folderId !== undefined &&
                input.folderId !== existing.folderId
            ) {
                this.folders.updateRuleScopes(
                    userId,
                    existing.folderId,
                    input.folderId,
                    id,
                );
            }
            if (resumedSource !== null) {
                this.ingestion.deliverSnapshot(userId, id, resumedSource);
            }
            return this.getFeed(userId, id);
        });
    }

    deleteFeed(userId: number, id: number): boolean {
        return this.repository.deleteFeed(userId, id);
    }

    subscriptionNeedsRefresh(feedId: number): boolean {
        return this.sources.subscriptionNeedsRefresh(feedId);
    }

    subscriptionsForExport(userId: number) {
        return this.sqlite.transaction(() => ({
            folders: this.folders.folderTree(userId),
            feeds: this.repository.publishedFeeds(userId),
        }))();
    }
}
