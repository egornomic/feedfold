import type Sqlite from "better-sqlite3";
import {
    articleOrdering,
    type FolderOrder,
    savedStream,
} from "../../../shared/article-ordering.js";
import { articlePage } from "../../../shared/article-page.js";
import {
    articleSearchColumns,
    normalizeSearchText,
} from "../../../shared/article-search.js";
import { averagePostingGap } from "../../../shared/posting-frequency.js";
import {
    type AppSettings,
    type Article,
    type ArticleFilters,
    type ArticlePage,
    type ArticleQuery,
    type Feed,
    type FeedSourceKind,
    MARK_READ_COUNT_CHANGED,
    type MarkReadAgeDays,
    markReadCutoff,
    type OlderArticleQuery,
} from "../../../shared/types.js";
import { ApplicationApiError, InvalidRequestError } from "../../errors.js";
import { recentSourcePosts } from "../feeds/schedule.js";
import {
    deleteOrphanSources,
    hiddenRuleIds,
    mapArticle,
    nextIdSql,
    now,
    type ParsedFeed,
    type Row,
    visibleClause,
} from "../shared.js";

// Detached saves only belong in Saved. Other queues start with subscriptions.
function articleSource(saved: boolean) {
    return saved
        ? "account_articles AS feed_articles LEFT JOIN feeds ON feeds.id = feed_articles.feed_id"
        : "feeds JOIN feed_articles ON feed_articles.feed_id = feeds.id";
}

// CROSS JOIN keeps SQLite from scanning the JSON list once per archived article.
const currentEntries = `FROM feed_sources
    JOIN json_each(feed_sources.current_article_ids) AS entry
    CROSS JOIN articles ON articles.id = entry.value AND articles.source_id = feed_sources.id
    WHERE feed_sources.id = ?`;

const articleDateSql =
    "COALESCE(articles.published_at, articles.discovered_at)";

export class ArticleRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    getSavedCount(userId: number): number {
        return Number(
            this.sqlite
                .prepare(
                    "SELECT COUNT(*) FROM saved_articles WHERE user_id = ?",
                )
                .pluck()
                .get(userId),
        );
    }

    private articleFilters(userId: number, query: ArticleFilters) {
        const savedOrder = query.state === "saved";
        const where = [
            savedOrder ? "feed_articles.user_id = ?" : "feeds.user_id = ?",
        ];
        const values: Array<string | number> = [userId];
        if (query.feedId !== undefined) {
            where.push("feeds.id = ?");
            values.push(query.feedId);
        }
        if (query.folderId !== undefined) {
            where.push(
                `feeds.folder_id IN (
           WITH RECURSIVE folder_tree(id) AS (
             SELECT id FROM folders WHERE id = ? AND user_id = ?
             UNION ALL
             SELECT folders.id FROM folders JOIN folder_tree ON folders.parent_id = folder_tree.id
             WHERE folders.user_id = ?
           ) SELECT id FROM folder_tree
         )`,
            );
            values.push(query.folderId, userId, userId);
        }
        if (
            query.state === "hidden" &&
            (query.feedId === undefined || query.folderId !== undefined)
        ) {
            throw new InvalidRequestError(
                "Choose one feed to view hidden articles.",
            );
        }
        const visibility =
            query.state === "hidden" ? `NOT (${visibleClause})` : visibleClause;
        const queueWhere = savedOrder
            ? ["feed_articles.is_saved = 1"]
            : [visibility];
        const queueValues: Array<string | number> = [];
        if (query.state === "unread") {
            queueWhere.push("feed_articles.is_read = 0");
        }
        if (query.state === "read") {
            queueWhere.push("feed_articles.is_read = 1");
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
            if ([...indexedSearch].length >= 3) {
                queueWhere.push(`articles.id IN (
                    SELECT rowid FROM article_search
                    WHERE article_search MATCH ? AND ${textMatch}
                )`);
                queueValues.push(
                    `"${indexedSearch.replaceAll('"', '""')}"`,
                    ...patterns,
                );
            } else {
                queueWhere.push(`EXISTS (
          SELECT 1 FROM article_search WHERE rowid = articles.id AND ${textMatch}
        )`);
                queueValues.push(...patterns);
            }
        }
        return { where, values, queueWhere, queueValues };
    }

    listArticlePage(userId: number, query: ArticleQuery): ArticlePage {
        const savedOrder = query.state === "saved";
        const { where, values, queueWhere, queueValues } = this.articleFilters(
            userId,
            query,
        );
        if (query.anchorId === undefined || query.state === "hidden") {
            where.push(...queueWhere);
            values.push(...queueValues);
        } else {
            where.push(`((${queueWhere.join(" AND ")}) OR articles.id = ?)`);
            values.push(...queueValues, query.anchorId);
        }
        // Saved has one entry per article, even if several feeds delivered it.
        // Pick a stable feed label from the deliveries that match the filters.
        const orderColumns = savedOrder
            ? "MIN(feed_articles.feed_id) AS feedId, feed_articles.saved_at AS sortAt"
            : `feed_articles.feed_id AS feedId, ${articleDateSql} AS sortAt,
               feeds.source_id AS sourceId, feeds.folder_id AS folderId, feeds.sort_direction AS sortDirection`;
        const contentSize =
            query.includeContent && query.anchorId === undefined
                ? ", coalesce(octet_length(articles.feed_content_html), 0) + coalesce(octet_length(articles.content_html), 0) AS contentBytes"
                : "";
        const positions = this.sqlite
            .prepare(
                `SELECT articles.id, ${orderColumns}${contentSize}
             FROM ${articleSource(savedOrder)}
             JOIN articles ON articles.id = feed_articles.article_id
             WHERE ${where.join(" AND ")}
             ${savedOrder ? "GROUP BY articles.id" : ""}`,
            )
            .all(...values) as Array<{
            id: number;
            contentBytes: number | undefined;
            sortAt: string | null;
            feedId: number | null;
            sourceId: number;
            folderId: number | null;
            sortDirection: Feed["sortDirection"];
        }>;
        const defaults = this.sqlite
            .prepare(
                "SELECT ordering, sort_direction AS sortDirection FROM settings WHERE user_id = ?",
            )
            .get(userId) as Pick<AppSettings, "ordering" | "sortDirection">;
        const folders = this.sqlite
            .prepare(
                "SELECT id, parent_id AS parentId, ordering, sort_direction AS sortDirection FROM folders WHERE user_id = ?",
            )
            .all(userId) as FolderOrder[];
        const orderFeed = articleOrdering(defaults, folders);
        const posts = recentSourcePosts(this.sqlite, now());
        const entries = positions.map(
            ({
                id,
                feedId,
                sortAt,
                sourceId,
                folderId,
                sortDirection,
                contentBytes,
            }) => ({
                id,
                contentBytes,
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
        const page = articlePage(
            entries,
            query,
            savedOrder ? "newest" : defaults.sortDirection,
        );
        if (!page) {
            throw new InvalidRequestError(
                "This article page has expired. Reload the list.",
            );
        }
        return {
            articles: this.loadArticles(userId, page.entries, {
                includeContent: query.includeContent === true,
                includeRules:
                    query.state === "hidden" ||
                    savedOrder ||
                    query.anchorId !== undefined,
            }),
            nextCursor: page.nextCursor,
            anchorIndex: page.anchorIndex,
        };
    }

    getArticle(userId: number, id: number): Article | null {
        return (
            this.loadArticles(userId, [{ id }], {
                includeContent: true,
                includeRules: true,
            })[0] ?? null
        );
    }

    private loadArticles(
        userId: number,
        entries: { id: number; feedId?: number | null }[],
        {
            includeContent,
            includeRules,
        }: { includeContent: boolean; includeRules: boolean },
    ): Article[] {
        const ids = entries.map((entry) => entry.id);
        if (!ids.length) {
            return [];
        }
        const content = includeContent
            ? `articles.feed_content_html AS feedContentHtml,
               articles.content_html AS contentHtml,
               ai.summary_text AS aiSummaryText,
               ai.prompt_id AS aiSummaryPromptId,
               ai.provider AS aiSummaryProvider,
               ai.model AS aiSummaryModel,
               ai.source_kind AS aiSummarySourceKind,
               ai.generated_at AS aiSummaryGeneratedAt,
               ai.input_tokens AS aiSummaryInputTokens,
               ai.output_tokens AS aiSummaryOutputTokens`
            : "NULL AS feedContentHtml, NULL AS contentHtml";
        const summaries = includeContent
            ? `LEFT JOIN article_ai_summaries ai
                 ON ai.article_id = articles.id AND ai.user_id = feed_articles.user_id
                 AND ai.source_revision = articles.content_revision`
            : "";
        const rows = this.sqlite
            .prepare(
                `SELECT articles.id,
                feed_articles.feed_id AS feedId,
                feed_articles.feed_title AS feedTitle,
                feed_sources.source_kind AS feedSourceKind,
                feed_articles.folder_id AS folderId,
                articles.title,
                articles.url,
                articles.author,
                articles.published_at AS publishedAt,
                articles.discovered_at AS discoveredAt,
                articles.summary,
                articles.image_url AS imageUrl,
                articles.media_json AS mediaJson,
                articles.content_source AS contentSource,
                articles.extraction_status AS extractionStatus,
                articles.extraction_error AS extractionError,
                feed_articles.is_read AS isRead,
                feed_articles.is_saved AS isSaved,
                ${includeRules ? `${hiddenRuleIds} AS hiddenByRuleIds,` : ""}
                ${content}
             FROM account_articles AS feed_articles
             ${includeRules ? "LEFT JOIN feeds ON feeds.id = feed_articles.feed_id" : ""}
             JOIN articles ON articles.id = feed_articles.article_id
             JOIN feed_sources ON feed_sources.id = articles.source_id
             ${summaries}
             WHERE feed_articles.user_id = ?
               AND feed_articles.article_id IN (${ids.map(() => "?").join(", ")})`,
            )
            .all(userId, ...ids) as Row[];
        // Joining the account view to an ordered JSON list makes SQLite
        // index the whole account. Look up only the page IDs, then reorder.
        const deliveries = Map.groupBy(
            rows.map(mapArticle),
            (article) => article.id,
        );
        return entries.flatMap(
            ({ id, feedId }) =>
                deliveries
                    .get(id)
                    ?.find(
                        (article) =>
                            feedId === undefined || article.feedId === feedId,
                    ) ?? [],
        );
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
            if (input.isRead !== undefined) {
                if (existing.feedId === null) {
                    this.sqlite
                        .prepare(
                            "UPDATE saved_articles SET is_read = ? WHERE user_id = ? AND article_id = ?",
                        )
                        .run(isRead ? 1 : 0, userId, id);
                } else {
                    // The saved_article_read_state trigger updates the saved copy.
                    this.sqlite
                        .prepare(
                            `UPDATE feed_articles SET is_read = ?
                             WHERE article_id = ? AND feed_id IN (
                                 SELECT id FROM feeds WHERE user_id = ?
                             )`,
                        )
                        .run(isRead ? 1 : 0, id, userId);
                }
            }
            if (isSaved && !existing.isSaved) {
                this.sqlite
                    .prepare(
                        `INSERT INTO saved_articles
                            (user_id, article_id, feed_title, is_read, saved_at)
                         VALUES (?, ?, ?, ?, ?)`,
                    )
                    .run(userId, id, existing.feedTitle, isRead ? 1 : 0, now());
            } else if (!isSaved && existing.isSaved) {
                this.sqlite
                    .prepare(
                        "DELETE FROM saved_articles WHERE user_id = ? AND article_id = ?",
                    )
                    .run(userId, id);
                if (existing.feedId === null) {
                    deleteOrphanSources(this.sqlite);
                }
            }
            return { ...existing, isRead, isSaved };
        })();
    }

    private olderUnreadSelection(userId: number, query: OlderArticleQuery) {
        const { where, values, queueWhere, queueValues } = this.articleFilters(
            userId,
            query,
        );
        where.push(
            ...queueWhere,
            "feed_articles.is_read = 0",
            `${articleDateSql} < ?`,
        );
        return {
            selection: `SELECT DISTINCT articles.id FROM ${articleSource(query.state === "saved")}
              JOIN articles ON articles.id = feed_articles.article_id
              WHERE ${where.join(" AND ")}`,
            values: [...values, ...queueValues, query.olderThan],
        };
    }

    private countSelection(
        selection: string,
        values: Array<string | number>,
    ): number {
        return Number(
            this.sqlite
                .prepare(`SELECT COUNT(*) FROM (${selection})`)
                .pluck()
                .get(...values),
        );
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
        return { count: this.countSelection(selection, values), olderThan };
    }

    markArticlesRead(
        userId: number,
        input:
            | (OlderArticleQuery & { confirmedCount: number })
            | { articleIds: number[] },
    ): number {
        return this.sqlite.transaction(() => {
            const { selection, values } =
                "articleIds" in input
                    ? {
                          selection: `SELECT DISTINCT article_id FROM account_articles
                       WHERE user_id = ? AND is_read = 0
                         AND article_id IN (SELECT value FROM json_each(?))`,
                          values: [userId, JSON.stringify(input.articleIds)],
                      }
                    : this.olderUnreadSelection(userId, input);
            const count = this.countSelection(selection, values);
            if (count === 0) {
                return 0;
            }
            if ("confirmedCount" in input && count !== input.confirmedCount) {
                throw new ApplicationApiError(409, MARK_READ_COUNT_CHANGED);
            }
            this.sqlite
                .prepare(
                    `UPDATE feed_articles SET is_read = 1 WHERE article_id IN (${selection})
           AND feed_id IN (SELECT id FROM feeds WHERE user_id = ?)`,
                )
                .run(...values, userId);
            this.sqlite
                .prepare(
                    `UPDATE saved_articles SET is_read = 1 WHERE article_id IN (${selection})
           AND user_id = ?`,
                )
                .run(...values, userId);
            return count;
        })();
    }

    storeParsedFeedArticles(sourceId: number, parsed: ParsedFeed): Set<number> {
        const changedArticleIds = new Set<number>();
        const entries = new Map<number, string | null>();
        const { sourceKind, lastSuccessAt } = this.sqlite
            .prepare(
                "SELECT source_kind AS sourceKind, last_success_at AS " +
                    "lastSuccessAt FROM feed_sources WHERE id = ?",
            )
            .get(sourceId) as {
            sourceKind: FeedSourceKind;
            lastSuccessAt: string | null;
        };
        const observedAt = now();
        const findExisting = this.sqlite.prepare(
            `SELECT id, title, url, author, published_at AS publishedAt, summary,
              image_url AS imageUrl, media_json AS mediaJson,
              feed_content_html AS feedContentHtml, extraction_status AS extractionStatus
       FROM articles WHERE source_id = ? AND external_id = ?`,
        );
        const insert = this.sqlite.prepare(
            `INSERT INTO articles (
         id, source_id, external_id, title, url, author, published_at, discovered_at,
         summary, image_url, media_json, feed_content_html, extraction_status, schedule_posted_at
       ) VALUES (${nextIdSql("articles")}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const update = this.sqlite.prepare(
            `UPDATE articles
           SET title = ?, url = ?, author = ?, published_at = ?, summary = ?,
               image_url = CASE WHEN ? = 1 THEN ? ELSE image_url END,
               media_json = ?,
               feed_content_html = ?,
               content_html = CASE WHEN ? = 1 THEN NULL ELSE content_html END,
               content_source = CASE WHEN ? = 1 THEN NULL ELSE content_source END,
               extraction_status = CASE WHEN ? = 1 THEN ? ELSE extraction_status END,
               extraction_error = CASE WHEN ? = 1 THEN NULL ELSE extraction_error END,
               content_revision = content_revision + ?
           WHERE id = ?`,
        );
        for (const article of parsed.articles) {
            const media = article.media ?? null;
            const mediaJson = media ? JSON.stringify(media) : null;
            const extractionStatus = "feed";
            const existing = findExisting.get(sourceId, article.externalId) as
                | Row
                | undefined;
            if (existing) {
                entries.set(Number(existing.id), article.publishedAt);
                const publishedAt =
                    sourceKind === "web" && article.publishedAt === null
                        ? existing.publishedAt
                        : article.publishedAt;
                const sourceChanged =
                    existing.url !== article.url ||
                    existing.feedContentHtml !== article.feedContentHtml;
                const statusChanged =
                    media !== null && existing.extractionStatus !== "feed";
                const resetExtraction = sourceChanged || statusChanged;
                const replaceImage =
                    resetExtraction || existing.extractionStatus !== "complete";
                const aiSourceChanged =
                    resetExtraction ||
                    existing.title !== article.title ||
                    existing.author !== article.author ||
                    existing.summary !== article.summary;
                const changed =
                    aiSourceChanged ||
                    existing.publishedAt !== publishedAt ||
                    existing.mediaJson !== mediaJson ||
                    (replaceImage && existing.imageUrl !== article.imageUrl);
                if (!changed) {
                    continue;
                }
                const articleId = Number(existing.id);
                update.run(
                    article.title,
                    article.url,
                    article.author,
                    publishedAt,
                    article.summary,
                    replaceImage ? 1 : 0,
                    article.imageUrl,
                    mediaJson,
                    article.feedContentHtml,
                    resetExtraction ? 1 : 0,
                    resetExtraction ? 1 : 0,
                    resetExtraction ? 1 : 0,
                    extractionStatus,
                    resetExtraction ? 1 : 0,
                    aiSourceChanged ? 1 : 0,
                    articleId,
                );
                changedArticleIds.add(articleId);
                continue;
            }
            const discoveredAt = now();
            const result = insert.run(
                sourceId,
                article.externalId,
                article.title,
                article.url,
                article.author,
                sourceKind === "web"
                    ? (article.publishedAt ?? discoveredAt)
                    : article.publishedAt,
                discoveredAt,
                article.summary,
                article.imageUrl,
                mediaJson,
                article.feedContentHtml,
                extractionStatus,
                article.publishedAt ??
                    (lastSuccessAt === null ? null : observedAt),
            );
            const articleId = Number(result.lastInsertRowid);
            changedArticleIds.add(articleId);
            entries.set(articleId, article.publishedAt);
        }

        // History outlives the publisher's current feed. Keep its membership
        // and order for new subscriptions and unchanged (304) responses.
        const current = [...entries];
        if (current.every(([, date]) => date !== null)) {
            current.sort(([, a], [, b]) => String(b).localeCompare(String(a)));
        }
        this.sqlite
            .prepare(
                "UPDATE feed_sources SET current_article_ids = ? WHERE id = ?",
            )
            .run(JSON.stringify(current.map(([id]) => id)), sourceId);
        return changedArticleIds;
    }

    deliverSourceArticles(
        feedId: number,
        sourceId: number,
        initialArticleLimit?: number,
    ): Set<number> {
        const delivered = new Set<number>();
        if (initialArticleLimit !== undefined) {
            this.sqlite
                .prepare(
                    `INSERT OR IGNORE INTO ignored_feed_articles (feed_id, external_id)
                 SELECT ?, articles.external_id
                 ${currentEntries} AND entry.key >= ?`,
                )
                .run(feedId, sourceId, initialArticleLimit);
        }
        const candidates = this.sqlite
            .prepare(
                `SELECT articles.id, articles.url, articles.title
             ${currentEntries}
               AND NOT EXISTS (SELECT 1 FROM ignored_feed_articles
                   WHERE feed_id = ? AND external_id = articles.external_id)
               AND NOT EXISTS (SELECT 1 FROM feed_articles
                   WHERE feed_id = ? AND article_id = articles.id)
             ORDER BY entry.key`,
            )
            .all(sourceId, feedId, feedId) as Array<{
            id: number;
            url: string | null;
            title: string;
        }>;
        if (candidates.length === 0) {
            return delivered;
        }
        const settings = this.sqlite
            .prepare(
                `SELECT feeds.user_id AS userId, feed_sources.source_kind AS sourceKind,
                settings.duplicate_article_window_days AS windowDays
         FROM feeds
         JOIN feed_sources ON feed_sources.id = feeds.source_id
         JOIN settings ON settings.user_id = feeds.user_id
         WHERE feeds.id = ? AND feeds.source_id = ?`,
            )
            .get(feedId, sourceId) as
            | { userId: number; sourceKind: FeedSourceKind; windowDays: number }
            | undefined;
        if (!settings) {
            return delivered;
        }
        const duplicateCutoff = new Date(
            Date.now() - settings.windowDays * 24 * 60 * 60 * 1_000,
        ).toISOString();
        const sameFeedWebArticle = this.sqlite.prepare(
            `SELECT feed_articles.article_id AS articleId, articles.source_id AS sourceId
       FROM feed_articles
       JOIN articles ON articles.id = feed_articles.article_id
       WHERE feed_articles.feed_id = ? AND ? IS NOT NULL AND articles.url = ?
       LIMIT 1`,
        );
        // Match the partial title index so SQLite can look up both keys
        // without walking the reader's deliveries for each new article.
        const titleMatch =
            settings.sourceKind === "web"
                ? ""
                : "OR (articles.title <> '' AND articles.title = @title)";
        const duplicate = this.sqlite.prepare(
            `SELECT 1
             FROM articles
             JOIN feed_articles ON articles.id = feed_articles.article_id
             JOIN feeds ON feeds.id = feed_articles.feed_id
             WHERE feeds.user_id = @userId AND feed_articles.delivered_at >= @cutoff
               AND (articles.url = @url ${titleMatch})
             LIMIT 1`,
        );
        const insert = this.sqlite.prepare(
            `INSERT INTO feed_articles (feed_id, article_id, is_read, delivered_at)
       VALUES (?, ?, COALESCE((
         SELECT is_read FROM saved_articles WHERE user_id = ? AND article_id = ?
       ), 0), ?)`,
        );
        for (const row of candidates) {
            const previous =
                settings.sourceKind === "web"
                    ? (sameFeedWebArticle.get(feedId, row.url, row.url) as
                          | { articleId: number; sourceId: number }
                          | undefined)
                    : undefined;
            if (
                previous &&
                previous.sourceId !== sourceId &&
                previous.articleId !== row.id
            ) {
                this.sqlite
                    .prepare(
                        `UPDATE saved_articles SET article_id = ?
             WHERE user_id = ? AND article_id = ?`,
                    )
                    .run(row.id, settings.userId, previous.articleId);
                this.sqlite
                    .prepare(
                        "DELETE FROM article_rule_matches WHERE feed_id = ? AND article_id = ?",
                    )
                    .run(feedId, previous.articleId);
                this.sqlite
                    .prepare(
                        `UPDATE feed_articles SET article_id = ?
             WHERE feed_id = ? AND article_id = ?`,
                    )
                    .run(row.id, feedId, previous.articleId);
                delivered.add(row.id);
                continue;
            }
            const isDuplicate = duplicate.get({
                userId: settings.userId,
                cutoff: duplicateCutoff,
                url: row.url,
                title: row.title,
            });
            if (isDuplicate) {
                continue;
            }
            insert.run(feedId, row.id, settings.userId, row.id, now());
            delivered.add(row.id);
        }
        return delivered;
    }
}
