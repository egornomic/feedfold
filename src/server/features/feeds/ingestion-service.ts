import type Sqlite from "better-sqlite3";
import { INITIAL_ARTICLE_LIMIT } from "../../../shared/feed-preview.js";
import { cleanArticleHtml } from "../../article-html.js";
import type { LoadedFeedSource } from "../../feed-source-loader.js";
import { QuotaExceededError, type QuotaService } from "../../quota.js";
import { publicArticleFields, publicXLinks } from "../../x-links.js";
import type { RuleRepository } from "../rules/repository.js";
import { now } from "../shared.js";
import { FeedContentRepository } from "./content-repository.js";
import type { FeedRepository, SourceSubscription } from "./repository.js";

export interface SuccessfulFeedRefresh extends LoadedFeedSource {
    httpStatus: number;
    scheduled?: boolean;
    refreshId?: string;
}

export class FeedIngestionService {
    private readonly content: FeedContentRepository;
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly feeds: FeedRepository,
        private readonly rules: RuleRepository,
        private readonly quotas: QuotaService,
    ) {
        this.content = new FeedContentRepository(sqlite);
    }

    deliverSnapshot(userId: number, feedId: number, sourceId: number): void {
        if (this.feeds.hasSnapshot(sourceId)) {
            this.deliver(
                sourceId,
                {
                    userId,
                    feedId,
                    initialized: !this.feeds.subscriptionNeedsRefresh(feedId),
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
            : this.content.initialArticleIds(feedId, INITIAL_ARTICLE_LIMIT);
        const linked = this.content.linkExisting(subscription, initialIds);
        let added: number[] = [];
        try {
            // Roll back only new ownership for the account that ran out of room.
            added = this.sqlite.transaction(() => {
                const delivered = this.content.deliverNew(
                    subscription,
                    sourceId,
                    initialIds,
                );
                if (delivered.length) {
                    this.quotas.assertAccountStorage(userId);
                }
                this.feeds.markSubscriptionInitialized(feedId, now());
                return delivered;
            })();
        } catch (error) {
            if (!(error instanceof QuotaExceededError)) {
                throw error;
            }
            this.feeds.recordDeliveryError(feedId, error.message);
        }
        // Changed content is matched for every owner after delivery. Existing
        // readers get the new feed's filters without replaying read actions.
        this.rules.matchDelivery(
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

        return this.sqlite.transaction(() => {
            if (
                input.refreshId !== undefined &&
                !this.feeds.isCurrentRefresh(sourceId, input.refreshId)
            ) {
                return null;
            }

            const initialRefresh = !this.feeds.hasSnapshot(sourceId);
            if (initialRefresh && input.httpStatus === 304) {
                this.feeds.markFeedFailure(sourceId, {
                    httpStatus: 304,
                    errorKind: "http",
                    error: "The publisher reported no change before sending a feed.",
                });
                return null;
            }
            if (parsed) {
                this.feeds.updateFromParsedFeed(sourceId, parsed);
            }
            const changedArticleIds = parsed
                ? this.content.storeSnapshot(sourceId, parsed, input.etag)
                : new Set<number>();
            this.quotas.assertGlobalStorage();
            this.feeds.completeSuccessfulRefresh(sourceId, {
                ...input,
                scheduled: input.scheduled === true || initialRefresh,
            });
            // A refresh commits the snapshot, account deliveries and rule
            // matches together. Each subscriber has its own quota savepoint.
            for (const subscription of this.feeds.listDeliverableSourceSubscriptions(
                sourceId,
            )) {
                this.deliver(sourceId, subscription, changedArticleIds);
            }
            this.rules.recomputeRulesForArticles(changedArticleIds);
            return changedArticleIds;
        })();
    }
}
