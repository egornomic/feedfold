import type Sqlite from "better-sqlite3";
import { cleanArticleHtml } from "../../content/html.js";
import { publicArticleFields, publicXLinks } from "../../content/x-links.js";
import { QuotaExceededError, type QuotaService } from "../../quota.js";
import { now, writeTransaction } from "../../sqlite.js";
import type { RuleMatches } from "../rules/matches.js";
import { FeedContentRepository } from "./content-repository.js";
import type { LoadedFeedSource } from "./source-loader.js";
import type {
    FeedSourceRepository,
    SourceSubscription,
} from "./source-repository.js";

export interface SuccessfulFeedRefresh extends LoadedFeedSource {
    httpStatus: number;
    scheduled?: boolean;
    refreshId?: string;
}

export class FeedIngestionService {
    private readonly content: FeedContentRepository;
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly sources: FeedSourceRepository,
        private readonly matches: RuleMatches,
        private readonly quotas: QuotaService,
    ) {
        this.content = new FeedContentRepository(sqlite);
    }

    deliverSnapshot(userId: number, feedId: number, sourceId: number): void {
        if (this.sources.hasSnapshot(sourceId)) {
            this.deliver(
                sourceId,
                {
                    userId,
                    feedId,
                    initialized: !this.sources.subscriptionNeedsRefresh(feedId),
                },
                new Set(),
            );
        }
    }

    private deliver(
        sourceId: number,
        subscription: SourceSubscription,
        changed: ReadonlySet<number>,
    ): void {
        const { userId, feedId, initialized } = subscription;
        const initialIds = initialized
            ? undefined
            : this.content.initialArticleIds(feedId);
        const linked = this.content.linkExisting(subscription, initialIds);
        let added: number[] = [];
        try {
            // Roll back only new ownership for the account that ran out of room.
            added = writeTransaction(this.sqlite, () => {
                const delivered = this.content.deliverNew(
                    subscription,
                    sourceId,
                    initialIds,
                );
                if (delivered.length) {
                    this.quotas.assertAccountStorage(userId);
                }
                this.sources.markSubscriptionInitialized(feedId, now());
                return delivered;
            });
        } catch (error) {
            if (!(error instanceof QuotaExceededError)) {
                throw error;
            }
            this.sources.recordDeliveryError(feedId, error.message);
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
        const parsed = input.parsed
            ? {
                  ...input.parsed,
                  title: publicXLinks(input.parsed.title),
                  siteUrl: publicXLinks(input.parsed.siteUrl),
                  articles: input.parsed.articles.map((article) => ({
                      ...article,
                      ...publicArticleFields(article),
                      feedContentHtml: article.feedContentHtml
                          ? cleanArticleHtml(
                                article.feedContentHtml,
                                article.url ??
                                    input.parsed?.siteUrl ??
                                    undefined,
                            )
                          : null,
                  })),
              }
            : undefined;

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
            if (parsed) {
                this.sources.updateFromParsedFeed(sourceId, parsed);
            }
            const changedArticleIds = parsed
                ? this.content.storeSnapshot(sourceId, parsed, input.etag)
                : new Set<number>();
            this.quotas.assertGlobalStorage();
            this.sources.completeSuccessfulRefresh(sourceId, {
                ...input,
                scheduled: input.scheduled === true || initialRefresh,
            });
            // A refresh commits the snapshot, account deliveries and rule
            // matches together. Each subscriber has its own quota savepoint.
            for (const subscription of this.sources.listDeliverableSourceSubscriptions(
                sourceId,
            )) {
                this.deliver(sourceId, subscription, changedArticleIds);
            }
            this.matches.updateArticles(changedArticleIds);
            return changedArticleIds;
        });
    }
}
