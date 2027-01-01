import type Sqlite from "better-sqlite3";
import { cleanArticleHtml } from "../../content/html.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import { QuotaExceededError, type QuotaService } from "../../quota.js";
import { writeTransaction } from "../../sqlite.js";
import type { RuleMatches } from "../rules/matches.js";
import { FeedDeliveryRepository } from "./delivery-repository.js";
import {
    type DownloadedFeed,
    downloadedSnapshot,
    type FeedUpdate,
    type ParsedFeed,
} from "./publication.js";
import {
    activeSubscriptions,
    feedSubscription,
    type SourceSubscription,
} from "./queries.js";
import { storeSnapshot } from "./snapshot.js";
import type { FeedSourceRepository } from "./source-repository.js";

type SuccessfulFeedRefresh = FeedUpdate & {
    scheduled?: boolean;
    refreshId?: string;
};

function publicFeed(feed: ParsedFeed, xMirrors: XMirrors): ParsedFeed {
    return {
        ...feed,
        title: xMirrors.publicLinks(feed.title),
        siteUrl: xMirrors.publicLinks(feed.siteUrl),
        articles: feed.articles.map((article) => ({
            ...article,
            ...xMirrors.articleFields(article),
            feedContentHtml: article.feedContentHtml
                ? cleanArticleHtml(
                      article.feedContentHtml,
                      article.url ?? feed.siteUrl ?? undefined,
                      xMirrors,
                  )
                : null,
        })),
    };
}

export class FeedIngestionService {
    private readonly deliveries: FeedDeliveryRepository;
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly sources: FeedSourceRepository,
        private readonly matches: RuleMatches,
        private readonly quotas: QuotaService,
        private readonly xMirrors: XMirrors,
    ) {
        this.deliveries = new FeedDeliveryRepository(sqlite);
    }

    deliverSnapshot(feedId: number, preview?: DownloadedFeed): void {
        const subscription = feedSubscription(this.sqlite, feedId);
        const { sourceId } = subscription;
        // A shared snapshot can have advanced since discovery.
        if (this.sources.hasSnapshot(sourceId)) {
            this.deliver(subscription, new Set());
        } else if (preview) {
            this.completeRefresh(sourceId, downloadedSnapshot(preview));
        }
    }

    private deliver(
        subscription: SourceSubscription,
        changed: ReadonlySet<number>,
    ): void {
        const { userId, feedId, initializedAt } = subscription;
        const initialIds =
            initializedAt !== null
                ? undefined
                : this.deliveries.initialArticleIds(feedId);
        const linked = this.deliveries.linkExisting(subscription, initialIds);
        let added: number[] = [];
        try {
            // Roll back only new ownership for the account that ran out of room.
            added = writeTransaction(this.sqlite, () => {
                const delivered = this.deliveries.deliverNew(
                    subscription,
                    initialIds,
                );
                if (delivered.length) {
                    this.quotas.assertAccountStorage(userId);
                }
                this.deliveries.markInitialized(feedId);
                return delivered;
            });
        } catch (error) {
            if (!(error instanceof QuotaExceededError)) {
                throw error;
            }
            this.deliveries.recordDeliveryError(feedId, error.message);
        }
        // Changed content is matched for every owner after delivery. Existing
        // readers get the new feed's filters without replaying read actions.
        this.matches.matchDelivery(
            userId,
            feedId,
            added.filter((id) => !changed.has(id)),
            linked,
        );
    }

    completeRefresh(
        sourceId: number,
        input: SuccessfulFeedRefresh,
    ): ReadonlySet<number> | null {
        const parsed = input.parsed && publicFeed(input.parsed, this.xMirrors);

        return writeTransaction(this.sqlite, () => {
            if (
                input.refreshId !== undefined &&
                !this.sources.isCurrentRefresh(sourceId, input.refreshId)
            ) {
                return null;
            }

            const initialRefresh = !this.sources.hasSnapshot(sourceId);
            if (initialRefresh && input.httpStatus === 304) {
                this.sources.markFeedFailure(sourceId, {
                    httpStatus: 304,
                    errorKind: "http",
                    error: "The publisher reported no change before sending a feed.",
                });
                return null;
            }
            const changedArticleIds = parsed
                ? storeSnapshot(this.sqlite, sourceId, parsed, input.etag)
                : new Set<number>();
            this.quotas.assertGlobalStorage();
            this.sources.completeSuccessfulRefresh(sourceId, {
                ...input,
                scheduled: input.scheduled === true || initialRefresh,
            });
            // A refresh commits the snapshot, account deliveries and rule
            // matches together. Each subscriber has its own quota savepoint.
            for (const subscription of activeSubscriptions(
                this.sqlite,
                sourceId,
            )) {
                this.deliver(subscription, changedArticleIds);
            }
            this.matches.updateArticles(changedArticleIds);
            return changedArticleIds;
        });
    }
}
