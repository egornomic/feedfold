import type Sqlite from "better-sqlite3";
import type {
    ArticleFilters,
    ArticlePageRequest,
    ArticleQuery,
} from "../../../shared/api/inputs.js";
import type { StoryHeadline } from "../../../shared/article-ordering.js";
import {
    articleOrdering,
    type FolderOrder,
    type ReadingOrder,
    savedStream,
} from "../../../shared/article-ordering.js";
import { ArticleSnapshots } from "../../../shared/article-page.js";
import {
    MARK_READ_COUNT_CHANGED,
    markReadCutoff,
    type OlderArticleQuery,
} from "../../../shared/article-query.js";
import {
    articleSearchColumns,
    normalizeSearchText,
} from "../../../shared/article-search.js";
import { averagePostingGap } from "../../../shared/posting-frequency.js";
import type { MarkReadAgeDays } from "../../../shared/reading-options.js";
import type {
    AppSettings,
    Article,
    ArticlePage,
    Feed,
} from "../../../shared/types.js";
import { ApplicationApiError } from "../../errors.js";
import { now, type Row, toBoolean } from "../../sqlite.js";
import { articleSummaryColumns } from "../ai/records.js";
import { recentSourcePosts } from "../feeds/schedule.js";
import { folderBranchSql } from "../folders/branch.js";
import { hiddenRuleIds, visibleClause } from "../rules/visibility.js";
import { articleCounts } from "./counts.js";
import { mapArticle } from "./records.js";

const firstMembership = `SELECT feed_id FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
    WHERE feed_articles.user_id = library.user_id AND article_id = library.article_id
    ORDER BY (${visibleClause}) DESC, feed_id LIMIT 1`;

const articleDateSql =
    "COALESCE(articles.x_repost_sort_at, articles.published_at, articles.discovered_at)";

const headlineColumns = `articles.id, articles.title, articles.url,
    articles.source_id AS sourceId, ${articleDateSql} AS date,
    CASE WHEN articles.published_at IS NOT NULL THEN articles.x_post_kind END AS xPostKind,
    articles.x_quoted_id AS xQuotedId, articles.x_thread_id AS xThreadId,
    articles.media_json IS NOT NULL AS hasMedia`;

export class ArticleRepository {
    readonly snapshots = new ArticleSnapshots();

    constructor(private readonly sqlite: Sqlite.Database) {}

    getSavedCount(userId: number): number {
        return Number(
            this.sqlite
                .prepare(
                    "SELECT COUNT(*) FROM library_articles WHERE user_id = ? AND saved_at IS NOT NULL",
                )
                .pluck()
                .get(userId),
        );
    }

    getCounts(userId: number) {
        const { feeds, folders, all, unread } = articleCounts(
            this.sqlite,
            userId,
        );
        return {
            feeds,
            folders,
            counts: { all, unread, saved: this.getSavedCount(userId) },
        };
    }

    private selection(userId: number, query: ArticleQuery, ids?: number[]) {
        const saved = query.state === "saved";
        const anchor = query.state === "hidden" ? undefined : query.anchorId;
        const scope: string[] = [];
        const values: Array<number | string> = [];
        if (query.feedId !== undefined) {
            scope.push("feeds.id = ?");
            values.push(query.feedId);
        }
        if (query.folderId !== undefined) {
            scope.push(`feeds.folder_id IN (${folderBranchSql})`);
            values.push(query.folderId, userId, userId);
        }
        let membership = "min(feed_articles.feed_id)";
        if (!saved) {
            if (anchor !== undefined) {
                // A direct link can open a hidden item. Prefer a visible
                // delivery when the same item also matches this queue.
                membership = `coalesce(
                    min(feed_articles.feed_id) FILTER (WHERE ${visibleClause}),
                    min(feed_articles.feed_id) FILTER (WHERE feed_articles.article_id = @anchorId)
                )`;
            } else {
                scope.push(
                    query.state === "hidden"
                        ? `NOT (${visibleClause})`
                        : visibleClause,
                );
            }
        }
        const scopeFilter = scope.length ? `AND ${scope.join(" AND ")}` : "";

        // Choose one matching subscription before ordering or paging. A
        // detached save needs no subscription, even if its old rules hid it.
        let feed = "";
        const scoped =
            query.feedId !== undefined || query.folderId !== undefined;
        if (scoped && !ids) {
            // Start with the requested subscriptions, not the whole library.
            feed = `JOIN (
                SELECT feed_articles.article_id, ${membership} AS feed_id FROM feeds
                JOIN feed_articles ON feed_articles.feed_id = feeds.id
                WHERE feeds.user_id = @userId ${scopeFilter}
                GROUP BY feed_articles.article_id
              ) chosen ON chosen.article_id = library.article_id
              JOIN feeds ON feeds.id = chosen.feed_id`;
        } else if (scoped || !saved) {
            feed = `JOIN feeds ON feeds.id = (
                SELECT ${membership} FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
                WHERE feed_articles.user_id = library.user_id AND feed_articles.article_id = library.article_id
                  ${scopeFilter}
            )`;
        } else if (query.groupBy === "feed") {
            feed = `LEFT JOIN feeds ON feeds.id = (${firstMembership})`;
        }
        const queueWhere: string[] = [];
        if (ids) {
            queueWhere.push(
                "library.article_id IN (SELECT value FROM json_each(@ids))",
            );
        }
        if (saved) {
            queueWhere.push("library.saved_at IS NOT NULL");
        }
        if (query.state === "unread") {
            queueWhere.push("library.is_read = 0");
        }
        if (query.state === "read") {
            queueWhere.push("library.is_read = 1");
        }
        if (query.search) {
            const search = normalizeSearchText(query.search);
            const indexedSearch = search.split("\0", 1)[0] ?? "";
            const escaped = search.replace(/[\\%_]/g, "\\$&");
            const textMatch = `(${articleSearchColumns
                .map(
                    (column) =>
                        `COALESCE(${column}, '') LIKE ? ESCAPE '\\' COLLATE NOCASE`,
                )
                .join(" OR ")})`;
            // Trigrams find candidates; LIKE preserves SQLite case rules and literal substrings.
            const patterns = Array<string>(articleSearchColumns.length).fill(
                `%${escaped}%`,
            );
            if (!ids && [...indexedSearch].length >= 3) {
                queueWhere.push(`articles.id IN (
                    SELECT rowid FROM article_search
                    WHERE article_search MATCH ? AND ${textMatch}
                )`);
                values.push(`"${indexedSearch.replaceAll('"', '""')}"`);
            } else {
                queueWhere.push(`EXISTS (
                    SELECT 1 FROM article_search WHERE rowid = articles.id AND ${textMatch}
                )`);
            }
            values.push(...patterns);
        }
        let filter = "";
        if (queueWhere.length) {
            filter = `AND (${queueWhere.join(" AND ")}`;
            if (anchor !== undefined) {
                filter += " OR library.article_id = @anchorId";
            }
            filter += ")";
        }
        return {
            feedId: feed ? "feeds.id" : "NULL",
            sql: `FROM library_articles library
                  JOIN articles INDEXED BY article_stats_idx ON articles.id = library.article_id
                  ${feed}
                  WHERE library.user_id = @userId ${filter}`,
            values: [
                {
                    userId,
                    anchorId: anchor ?? null,
                    ids: ids ? JSON.stringify(ids) : null,
                },
                ...values,
            ],
        };
    }

    listArticlePage(userId: number, request: ArticlePageRequest): ArticlePage {
        return this.sqlite.transaction(() => {
            const { query, entries, ...page } = this.snapshots.page(
                userId,
                request,
                (query) => this.readingOrder(userId, query),
                (query, ids) => this.pageEntries(userId, query, ids),
            );
            return {
                articles: this.loadArticles(userId, entries, {
                    detail: false,
                    includeRules:
                        query.state === "hidden" ||
                        query.state === "saved" ||
                        query.anchorId !== undefined,
                }),
                ...page,
            };
        })();
    }

    private pageEntries(userId: number, query: ArticleQuery, ids: number[]) {
        // Recheck the page against this account's current subscriptions,
        // article state, rules and search text before loading any bodies.
        const { sql, values, feedId } = this.selection(userId, query, ids);
        return this.sqlite
            .prepare(`SELECT articles.id, ${feedId} AS feedId ${sql}`)
            .all(...values) as {
            id: number;
            feedId: number | null;
        }[];
    }

    private readingOrder(userId: number, query: ArticleQuery): ReadingOrder {
        const savedOrder = query.state === "saved";
        const { sql, values, feedId } = this.selection(userId, query);
        const orderColumns = savedOrder
            ? "library.saved_at AS sortAt"
            : `${articleDateSql} AS sortAt,
               feeds.source_id AS sourceId, feeds.folder_id AS folderId, feeds.sort_direction AS sortDirection`;
        const positions = this.sqlite
            .prepare(
                `SELECT articles.id, ${feedId} AS feedId, ${orderColumns} ${sql}`,
            )
            .all(...values) as Array<{
            id: number;
            sortAt: string | null;
            feedId: number | null;
            sourceId: number;
            folderId: number | null;
            sortDirection: Feed["sortDirection"];
        }>;
        const defaults = this.sqlite
            .prepare(
                `SELECT ordering, sort_direction AS sortDirection, group_related_articles AS groupRelatedArticles
                 FROM settings WHERE user_id = ?`,
            )
            .get(userId) as Pick<AppSettings, "ordering" | "sortDirection"> & {
            groupRelatedArticles: number;
        };
        const folders = this.sqlite
            .prepare(
                "SELECT id, parent_id AS parentId, ordering, sort_direction AS sortDirection FROM folders WHERE user_id = ?",
            )
            .all(userId) as FolderOrder[];
        const { orderFeed, direction } = articleOrdering(
            defaults,
            folders,
            query,
        );
        const posts = recentSourcePosts(this.sqlite, now());
        const entries = positions.map(
            ({ id, feedId, sortAt, sourceId, folderId, sortDirection }) => ({
                id,
                feedId,
                sortAt:
                    sortAt === null
                        ? Number.MIN_SAFE_INTEGER
                        : Date.parse(sortAt),
                order:
                    savedOrder || feedId === null
                        ? savedStream
                        : orderFeed(
                              { id: feedId, folderId, sortDirection },
                              () =>
                                  averagePostingGap(
                                      posts(sourceId).map(Date.parse),
                                  ),
                          ),
            }),
        );
        return {
            entries,
            direction,
            groupRelatedArticles: toBoolean(defaults.groupRelatedArticles),
            loadHeadlines: (ids) =>
                this.sqlite
                    .prepare(`SELECT ${headlineColumns} FROM articles
                        WHERE articles.id IN (SELECT value FROM json_each(?))`)
                    .all(JSON.stringify(ids)) as StoryHeadline[],
            recentReads: () => {
                const time = Date.now();
                const since = new Date(time - 3 * 86_400_000).toISOString();
                const history = this.selection(userId, { state: "read" });
                return {
                    now: time,
                    read: this.sqlite
                        .prepare(`SELECT ${headlineColumns} ${history.sql}
                            AND library.read_at >= ? ORDER BY library.read_at DESC, articles.id DESC LIMIT 400`)
                        .all(...history.values, since) as StoryHeadline[],
                };
            },
        };
    }

    getArticle(userId: number, id: number): Article | null {
        return (
            this.loadArticles(userId, [{ id }], {
                detail: true,
                includeRules: true,
            })[0] ?? null
        );
    }

    private loadArticles(
        userId: number,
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
            .prepare(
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
                    json_group_array(json_object('feedId', feeds.id, 'visible', ${visibleClause}))
                 END FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
                 WHERE feed_articles.article_id = library.article_id AND feed_articles.user_id = library.user_id
                ) AS memberships,
                ${includeRules ? `${hiddenRuleIds} AS hiddenByRuleIds,` : ""}
                ${content}
             FROM json_each(?) page
             CROSS JOIN library_articles library ON library.user_id = @userId AND library.article_id = page.value ->> 'id'
             JOIN articles ON articles.id = library.article_id
             JOIN feed_sources ON feed_sources.id = articles.source_id
             LEFT JOIN feeds ON feeds.id = coalesce(page.value ->> 'feedId', (${firstMembership}))
                 AND feeds.user_id = library.user_id
             ${summaries}
             ORDER BY page.key`,
            )
            .all(JSON.stringify(entries), { userId }) as Row[];
        return rows.map(mapArticle);
    }

    updateArticleState(
        userId: number,
        id: number,
        input: { isRead?: boolean; isSaved?: boolean },
    ): Article | null {
        return this.sqlite.transaction(() => {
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
        })();
    }

    private olderUnreadSelection(userId: number, query: OlderArticleQuery) {
        const { sql, values } = this.selection(userId, query);
        return {
            selection: `SELECT library.article_id ${sql}
              AND library.is_read = 0 AND ${articleDateSql} < ?`,
            values: [...values, query.olderThan],
        };
    }

    previewMarkRead(
        userId: number,
        {
            olderThanDays,
            ...filters
        }: ArticleFilters & { olderThanDays: MarkReadAgeDays },
    ): { count: number; olderThan: string } {
        const olderThan = markReadCutoff(olderThanDays);
        const { selection, values } = this.olderUnreadSelection(userId, {
            ...filters,
            olderThan,
        });
        const count = Number(
            this.sqlite
                .prepare(`SELECT count(*) FROM (${selection})`)
                .pluck()
                .get(...values),
        );
        return { count, olderThan };
    }

    markArticlesRead(
        userId: number,
        input:
            | (OlderArticleQuery & { confirmedCount: number })
            | { articleIds: number[]; opened?: true },
    ): number {
        return this.sqlite.transaction(() => {
            const { selection, values } =
                "articleIds" in input
                    ? {
                          selection: "SELECT value FROM json_each(?)",
                          values: [JSON.stringify(input.articleIds)],
                      }
                    : this.olderUnreadSelection(userId, input);
            // A scroll or bulk clear is not evidence that the reader opened a story.
            const readAt = "opened" in input && input.opened ? now() : null;
            const { changes } = this.sqlite
                .prepare(
                    `UPDATE library_articles SET is_read = 1, read_at = ?
                 WHERE user_id = ? AND is_read = 0 AND article_id IN (${selection})`,
                )
                .run(readAt, userId, ...values);
            if (
                changes > 0 &&
                "confirmedCount" in input &&
                changes !== input.confirmedCount
            ) {
                throw new ApplicationApiError(409, MARK_READ_COUNT_CHANGED);
            }
            return changes;
        })();
    }
}
