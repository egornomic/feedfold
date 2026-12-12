import type Sqlite from "better-sqlite3";
import { cleanArticleHtml } from "../../article-html.js";
import { QuotaExceededError, type QuotaService } from "../../quota.js";
import type { ArticleRepository } from "../articles/repository.js";
import type { RuleRepository } from "../rules/repository.js";
import type { ParsedFeed } from "../shared.js";
import type { FeedRepository, SourceSubscription } from "./repository.js";

const INITIAL_ARTICLE_LIMIT = 10;

export interface SuccessfulFeedRefresh {
    httpStatus: number;
    etag: string | null;
    lastModified: string | null;
    scheduled?: boolean;
    parsed?: ParsedFeed;
    webMatchCount?: number;
    expectedSelectionRevision?: number;
}

export class FeedIngestionService {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly feeds: FeedRepository,
        private readonly articles: ArticleRepository,
        private readonly rules: RuleRepository,
        private readonly quotas: QuotaService,
    ) {}

    initializeSubscription(
        userId: number,
        feedId: number,
        sourceId: number,
    ): void {
        if (!this.feeds.isInitialSourceRefresh(sourceId)) {
            this.deliver(
                sourceId,
                { userId, feedId, initialized: false },
                new Set(),
            );
        }
    }

    private deliver(
        sourceId: number,
        { userId, feedId, initialized }: SourceSubscription,
        changed: ReadonlySet<number>,
    ): void {
        this.sqlite.transaction(() => {
            const delivered = this.articles.deliverSourceArticles(
                feedId,
                sourceId,
                initialized ? undefined : INITIAL_ARTICLE_LIMIT,
            );
            if (!initialized || delivered.size || changed.size) {
                this.quotas.assertAccountStorage(userId);
            }
            this.feeds.markSubscriptionInitialized(
                feedId,
                new Date().toISOString(),
            );
            // Changed articles are evaluated once for every owner after delivery.
            this.rules.recomputeRulesForFeedArticles(
                userId,
                feedId,
                [...delivered].filter((id) => !changed.has(id)),
            );
        })();
    }

    completeRefresh(sourceId: number, input: SuccessfulFeedRefresh): boolean {
        const parsed = input.parsed
            ? {
                  ...input.parsed,
                  articles: input.parsed.articles.map((article) => ({
                      ...article,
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
                input.expectedSelectionRevision !== undefined &&
                !this.feeds.selectionRevisionMatches(
                    sourceId,
                    input.expectedSelectionRevision,
                )
            ) {
                return false;
            }

            const initialRefresh = this.feeds.isInitialSourceRefresh(sourceId);
            if (parsed) {
                this.feeds.updateFromParsedFeed(sourceId, parsed);
            }
            const changedArticleIds = parsed
                ? this.articles.storeParsedFeedArticles(sourceId, parsed)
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
                try {
                    this.deliver(sourceId, subscription, changedArticleIds);
                } catch (error) {
                    if (!(error instanceof QuotaExceededError)) {
                        throw error;
                    }
                    this.feeds.recordDeliveryError(
                        subscription.feedId,
                        error.message,
                    );
                }
            }
            this.rules.recomputeRulesForArticles(changedArticleIds);
            return true;
        })();
    }
}
