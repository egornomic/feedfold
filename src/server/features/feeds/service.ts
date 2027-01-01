import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import type {
    FeedUpdateInput,
    PublishedFeedInput,
    WebFeedSelectionInput,
} from "../../../shared/api/inputs.js";
import {
    WEB_SELECTION_CHANGED,
    type WebFeedConfig,
} from "../../../shared/api/web-feeds.js";
import { channelKey, feedSourceKey } from "../../../shared/feed-identity.js";
import type { Feed } from "../../../shared/types.js";
import { resolveYouTubeFeed } from "../../../shared/youtube.js";
import { BoundedMap } from "../../bounded-map.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import {
    ApplicationApiError,
    InvalidRequestError,
    OperationForbiddenError,
    requireResource,
} from "../../errors.js";
import type { FeedCounts } from "../../queries/counts.js";
import type { ServicePolicy } from "../../service-policy.js";
import { writeTransaction } from "../../sqlite.js";
import type { FolderRepository } from "../folders/repository.js";
import type { FeedIngestionService } from "./ingestion-service.js";
import type {
    DownloadedFeed,
    ParsedFeed,
    WebFeedExtraction,
} from "./publication.js";
import { feedSubscription, publishedSnapshot, selectFeeds } from "./queries.js";
import type {
    FeedRepository,
    ImportSource,
    NewSubscription,
    WebSubscription,
} from "./repository.js";
import { webSelectionId } from "./web/selection.js";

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
        string,
        { feed: DownloadedFeed; expiresAt: number }
    >(8);

    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly repository: FeedRepository,
        private readonly folders: FolderRepository,
        private readonly servicePolicy: ServicePolicy,
        private readonly ingestion: FeedIngestionService,
        readonly xMirrors: XMirrors,
    ) {}

    publishedFeedUrl(value: string) {
        const url = new URL(value);
        return (
            this.xMirrors.timeline(url)?.feedUrl ??
            resolveYouTubeFeed(url) ??
            url.href
        );
    }

    listFeeds(userId: number, counts?: FeedCounts): Feed[] {
        return selectFeeds(
            this.sqlite,
            userId,
            this.xMirrors,
            undefined,
            counts,
        );
    }

    getFeed(userId: number, id: number): Feed | null {
        return selectFeeds(this.sqlite, userId, this.xMirrors, id)[0] ?? null;
    }

    publishedFeedIds(userId: number): Map<string, number> {
        return new Map(
            this.repository
                .publishedFeedAddresses(userId)
                .map(({ id, feedUrl }) => [
                    feedSourceKey(this.publishedFeedUrl(feedUrl)),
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

    publishedSnapshot(feedUrl: string) {
        return publishedSnapshot(this.sqlite, feedUrl);
    }

    // Preview the snapshot the reader will receive. For a new source, keep
    // the download briefly so following it needs no further publisher request.
    async previewSubscription(
        userId: number,
        feedUrl: string,
        load: () => Promise<DownloadedFeed>,
    ) {
        const shared = this.publishedSnapshot(feedUrl);
        if (shared) {
            return shared;
        }
        const feed = await load();
        this.previews.set(`${userId}:${feedUrl}`, {
            feed,
            expiresAt: Date.now() + 2 * 60_000,
        });
        return feed;
    }

    createFeed(userId: number, input: PublishedFeedInput): Feed {
        return writeTransaction(this.sqlite, () => {
            const feedUrl = this.publishedFeedUrl(input.feedUrl);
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
        const id = this.repository.createFeed(userId, input);
        if (!input.paused) {
            const key = `${userId}:${input.feedUrl}`;
            const preview = this.previews.get(key);
            this.ingestion.deliverSnapshot(
                id,
                preview && preview.expiresAt > Date.now()
                    ? preview.feed
                    : undefined,
            );
            this.previews.delete(key);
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
            return this.saveWebEntries(userId, id, sourceId, input);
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
        page: WebFeedExtraction,
    ): Feed {
        const config = webSelection(input.config, page.parsed);
        return writeTransaction(this.sqlite, () => {
            // Another tab can repair or delete the subscription during the download.
            this.webFeedSelection(userId, id, input.savedSelectionId);
            const sourceId = this.repository.updateWebFeedSelectionRecord(
                userId,
                id,
                config,
                page.parsed,
            );
            return this.saveWebEntries(userId, id, sourceId, page);
        });
    }

    private saveWebEntries(
        userId: number,
        id: number,
        sourceId: number,
        { parsed, httpStatus }: WebFeedExtraction,
    ) {
        this.ingestion.completeRefresh(sourceId, {
            httpStatus,
            etag: null,
            parsed,
        });
        return requireResource(this.getFeed(userId, id), "Feed");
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
        const url = this.publishedFeedUrl(address);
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
            const resume = this.repository.updateFeed(userId, existing, {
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
            if (resume) {
                this.ingestion.deliverSnapshot(id);
            }
            return this.getFeed(userId, id);
        });
    }

    deleteFeed(userId: number, id: number): boolean {
        return this.repository.deleteFeed(userId, id);
    }

    subscriptionNeedsRefresh(feedId: number): boolean {
        return feedSubscription(this.sqlite, feedId).initializedAt === null;
    }

    subscriptionsForExport(userId: number) {
        return this.sqlite.transaction(() => ({
            folders: this.folders.folderTree(userId),
            feeds: this.repository.publishedFeeds(userId),
        }))();
    }
}
