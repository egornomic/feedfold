import type Sqlite from "better-sqlite3";
import type {
    ArticleFilters,
    ArticlePageRequest,
    ArticleQuery,
} from "../../../shared/api/inputs.js";
import {
    ArticleSnapshots,
    orderedArticleIds,
    type PageOrder,
} from "../../../shared/reading/pages.js";
import {
    MARK_READ_COUNT_CHANGED,
    markReadCutoff,
    type OlderArticleQuery,
} from "../../../shared/reading/query.js";
import type { FeedPreviews } from "../../../shared/reading/stories.js";
import type { MarkReadAgeDays } from "../../../shared/reading-options.js";
import type { Article, ArticlePage } from "../../../shared/types.js";
import { ApplicationApiError } from "../../errors.js";
import { articleSummaryColumns } from "../../queries/article-fields.js";
import { hiddenRuleIds, visibleClause } from "../../queries/visibility.js";
import { now, writeTransaction } from "../../sqlite.js";
import { loadReadingOrder } from "./reading-order.js";
import { type ArticleRow, mapArticle } from "./records.js";
import {
    type ArticleReader,
    firstMembership,
    olderUnreadSelection,
    selectArticles,
} from "./selection.js";

export class ArticleRepository {
    readonly snapshots = new ArticleSnapshots();

    constructor(private readonly sqlite: Sqlite.Database) {}

    listArticlePage(userId: number, request: ArticlePageRequest): ArticlePage {
        return this.sqlite.transaction(() =>
            this.reader(userId).page(request),
        )();
    }

    reader(userId: number) {
        // A rule may change between pages. Check in the same read transaction
        // as the queue, the page recheck and its deliveries.
        const reader = {
            userId,
            hasVisibilityRules: !!this.sqlite
                .prepare(
                    `SELECT 1 FROM rules WHERE user_id = ? AND enabled = 1
                     AND action IN ('hide', 'keep') LIMIT 1`,
                )
                .get(userId),
        };
        const load = (query: ArticleQuery, at?: string) =>
            loadReadingOrder(this.sqlite, reader, query, at);
        const select = (query: ArticleQuery, ids: number[]) =>
            this.pageEntries(reader, query, ids);
        const page = (
            request: ArticlePageRequest,
            prepared?: PageOrder,
        ): ArticlePage => {
            const { query, entries, ...navigation } = this.snapshots.page(
                userId,
                request,
                prepared ?? load,
                select,
            );
            return {
                articles: this.loadArticles(reader, entries, {
                    detail: false,
                    includeRules:
                        query.state === "hidden" ||
                        query.state === "saved" ||
                        query.anchorId !== undefined,
                }),
                ...navigation,
            };
        };
        return {
            page,
            groupedOrder: (
                query: ArticleQuery,
                at: string,
                previews: FeedPreviews,
            ) => orderedArticleIds(load(query, at), query, select, previews),
        };
    }

    private pageEntries(
        reader: ArticleReader,
        query: ArticleQuery,
        ids: number[],
    ) {
        // Recheck the page against this account's current subscriptions,
        // article state, rules and search text before loading any bodies.
        const { sql, values, feedId } = selectArticles(reader, query, ids);
        return this.sqlite
            .prepare(`SELECT articles.id, ${feedId} AS feedId ${sql}`)
            .all(values) as {
            id: number;
            feedId: number | null;
        }[];
    }

    getArticle(userId: number, id: number): Article | null {
        return (
            this.loadArticles({ userId }, [{ id }], {
                detail: true,
                includeRules: true,
            })[0] ?? null
        );
    }

    getMediaSource(userId: number, id: number) {
        return this.sqlite
            .prepare(
                `SELECT a.url, a.feed_content_html AS feedContentHtml
             FROM library_articles l
             JOIN articles a ON a.id = l.article_id
             WHERE l.user_id = ? AND l.article_id = ?`,
            )
            .get(userId, id) as
            | Pick<Article, "url" | "feedContentHtml">
            | undefined;
    }

    private loadArticles(
        { userId, hasVisibilityRules = true }: ArticleReader,
        entries: { id: number; feedId?: number | null; storyId?: number }[],
        { detail, includeRules }: { detail: boolean; includeRules: boolean },
    ): Article[] {
        if (!entries.length) {
            return [];
        }
        const content = detail
            ? `articles.feed_content_html AS feedContentHtml,
               articles.content_html AS contentHtml,
               ${articleSummaryColumns}`
            : "NULL AS feedContentHtml, NULL AS contentHtml";
        const summaries = detail
            ? `LEFT JOIN article_ai_summaries
                 ON article_ai_summaries.article_id = articles.id AND article_ai_summaries.user_id = library.user_id`
            : "";
        const rows = this.sqlite
            .prepare<[string, { userId: number }], ArticleRow>(
                `SELECT articles.id, page.value ->> 'storyId' AS storyId,
                articles.content_revision AS contentRevision,
                feeds.id AS feedId,
                coalesce(feeds.title, library.saved_feed_title) AS feedTitle,
                feed_sources.source_kind AS feedSourceKind,
                feeds.folder_id AS folderId,
                articles.title,
                articles.url,
                articles.author,
                articles.x_post_kind AS xPostKind,
                articles.published_at AS publishedAt,
                articles.discovered_at AS discoveredAt,
                articles.summary,
                articles.image_url AS imageUrl,
                articles.media_json AS mediaJson,
                articles.content_source AS contentSource,
                articles.extraction_status AS extractionStatus,
                articles.extraction_error AS extractionError,
                library.is_read AS isRead,
                library.saved_at IS NOT NULL AS isSaved,
                (SELECT CASE WHEN count(*) > 1 THEN
                    json_group_array(json_object('feedId', feeds.id, 'visible', ${hasVisibilityRules ? visibleClause : 1}))
                 END FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
                 WHERE feed_articles.article_id = library.article_id AND feed_articles.user_id = library.user_id
                ) AS memberships,
                ${includeRules && hasVisibilityRules ? `${hiddenRuleIds} AS hiddenByRuleIds,` : ""}
                ${content}
             FROM json_each(?) page
             CROSS JOIN library_articles library ON library.user_id = @userId AND library.article_id = page.value ->> 'id'
             JOIN articles ON articles.id = library.article_id
             JOIN feed_sources ON feed_sources.id = articles.source_id
             LEFT JOIN feeds ON feeds.id = coalesce(page.value ->> 'feedId', (${firstMembership(hasVisibilityRules)}))
                 AND feeds.user_id = library.user_id
             ${summaries}
             ORDER BY page.key`,
            )
            .all(JSON.stringify(entries), { userId });
        return rows.map(mapArticle);
    }

    updateArticleState(
        userId: number,
        id: number,
        input: { isRead?: boolean; isSaved?: boolean },
    ): Article | null {
        return writeTransaction(this.sqlite, () => {
            const existing = this.getArticle(userId, id);
            if (!existing) {
                return null;
            }
            const { isRead = existing.isRead, isSaved = existing.isSaved } =
                input;
            if (!isSaved && existing.feedId === null) {
                this.sqlite
                    .prepare(
                        "DELETE FROM library_articles WHERE user_id = ? AND article_id = ?",
                    )
                    .run(userId, id);
            } else {
                this.sqlite
                    .prepare(
                        `UPDATE library_articles SET is_read = @read,
                       read_at = CASE WHEN is_read = @read THEN read_at WHEN @read THEN @now END,
                       saved_at = CASE WHEN @saved THEN coalesce(saved_at, @now) END,
                       saved_feed_title = CASE WHEN @saved THEN coalesce(saved_feed_title, @feedTitle) END
                     WHERE user_id = @userId AND article_id = @id`,
                    )
                    .run({
                        read: Number(isRead),
                        saved: Number(isSaved),
                        now: now(),
                        feedTitle: existing.feedTitle,
                        userId,
                        id,
                    });
            }
            return { ...existing, isRead, isSaved };
        });
    }

    previewMarkRead(
        userId: number,
        {
            olderThanDays,
            ...filters
        }: ArticleFilters & { olderThanDays: MarkReadAgeDays },
    ): { count: number; olderThan: string } {
        const olderThan = markReadCutoff(olderThanDays);
        const { selection, values } = olderUnreadSelection(userId, {
            ...filters,
            olderThan,
        });
        const count = Number(
            this.sqlite
                .prepare(`SELECT count(*) FROM (${selection})`)
                .pluck()
                .get(values),
        );
        return { count, olderThan };
    }

    markArticlesRead(
        userId: number,
        input:
            | (OlderArticleQuery & { confirmedCount: number })
            | { articleIds: number[]; opened?: true },
    ): number {
        return writeTransaction(this.sqlite, () => {
            const { selection, values } =
                "articleIds" in input
                    ? {
                          selection: "SELECT value FROM json_each(@ids)",
                          values: {
                              userId,
                              ids: JSON.stringify(input.articleIds),
                          },
                      }
                    : olderUnreadSelection(userId, input);
            // A scroll or bulk clear is not evidence that the reader opened a story.
            const readAt = "opened" in input && input.opened ? now() : null;
            const { changes } = this.sqlite
                .prepare(
                    `UPDATE library_articles SET is_read = 1, read_at = @readAt
                 WHERE user_id = @userId AND is_read = 0 AND article_id IN (${selection})`,
                )
                .run({ ...values, readAt });
            if (
                changes > 0 &&
                "confirmedCount" in input &&
                changes !== input.confirmedCount
            ) {
                throw new ApplicationApiError(409, MARK_READ_COUNT_CHANGED);
            }
            return changes;
        });
    }
}
