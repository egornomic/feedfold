import type Sqlite from "better-sqlite3";
import { telegramPostIdentity } from "../../shared/telegram.js";
import type {
    AiArticleSourceKind,
    AiProvider,
    Article,
    ArticleAiSummary,
    ArticleAiTranslation,
    ArticleMedia,
    FeedPollIntervalMinutes,
    FeedSourceKind,
    WebFeedConfig,
} from "../../shared/types.js";

interface FeedRecordBase {
    id: number;
    title: string;
    feedUrl: string;
    siteUrl: string | null;
    etag: string | null;
    lastModified: string | null;
    pollIntervalMinutes: FeedPollIntervalMinutes;
}

export type FeedRecord =
    | (FeedRecordBase & {
          sourceKind: "published";
          webConfig: null;
          selectionRevision: null;
          lastMatchCount: null;
      })
    | (FeedRecordBase & {
          sourceKind: "web";
          webConfig: WebFeedConfig;
          selectionRevision: number;
          lastMatchCount: number;
      });

export interface ParsedArticle {
    externalId: string;
    title: string;
    url: string | null;
    author: string | null;
    publishedAt: string | null;
    summary: string;
    imageUrl: string | null;
    media?: ArticleMedia | null;
    feedContentHtml: string | null;
}

export interface PublisherHints {
    ttl?: number;
    skipHours?: number[];
    skipDays?: string[];
}

export interface ParsedFeed extends PublisherHints {
    title: string;
    siteUrl: string | null;
    articles: ParsedArticle[];
}

export interface ExtractionRecord {
    id: number;
    url: string | null;
}

export interface AiArticleRecord {
    id: number;
    revision: number;
    title: string;
    url: string | null;
    author: string | null;
    media: ArticleMedia | null;
    contentHtml: string | null;
    feedContentHtml: string | null;
    excerpt: string;
    currentSummary: StoredArticleAiSummary | null;
}

export interface StoredArticleAiSummary extends ArticleAiSummary {
    sourceRevision: number;
    promptVersion: number;
}

export interface StoredArticleAiTranslation extends ArticleAiTranslation {
    sourceRevision: number;
    promptVersion: number;
}

export type Row = Record<string, unknown>;

export const WEB_FEED_POLL_INTERVAL_MINUTES = 180;
export const feedPollIntervalSql = "feed_sources.poll_interval_minutes";

export const folderBranchSql = `WITH RECURSIVE folder_tree(id) AS (
    SELECT id FROM folders WHERE id = ? AND user_id = ?
    UNION ALL
    SELECT folders.id FROM folders JOIN folder_tree ON folders.parent_id = folder_tree.id
    WHERE folders.user_id = ?
) SELECT id FROM folder_tree`;

// SQLite can reuse the largest deleted row ID. Old links and in-flight
// requests must never address a replacement record.
export function nextIdSql(
    table:
        | "users"
        | "feed_sources"
        | "feeds"
        | "articles"
        | "folders"
        | "rules",
): string {
    return `(SELECT MAX(id) + 1 FROM (
        SELECT MAX(id) AS id FROM ${table}
        UNION ALL SELECT id FROM deleted_ids WHERE table_name = '${table}'
    ))`;
}

export function now(): string {
    return new Date().toISOString();
}

export function toBoolean(value: unknown): boolean {
    return value === 1;
}

export function parseArticleMedia(value: unknown): ArticleMedia | null {
    return value === null ? null : (JSON.parse(String(value)) as ArticleMedia);
}

export const feedRecordColumns = `feed_sources.id, feed_sources.title,
  feed_sources.feed_url AS feedUrl, feed_sources.site_url AS siteUrl,
  feed_sources.source_kind AS sourceKind,
  feed_sources.etag, feed_sources.last_modified AS lastModified,
  ${feedPollIntervalSql} AS pollIntervalMinutes,
  source_web_feed_configs.config_json AS webConfigJson,
  source_web_feed_configs.selection_revision AS selectionRevision,
  source_web_feed_configs.last_match_count AS lastMatchCount`;

export function mapArticle(row: Row): Article {
    const id = Number(row.id);
    const url = row.url === null ? null : String(row.url);
    const hiddenByRuleIds = row.hiddenByRuleIds
        ? (JSON.parse(String(row.hiddenByRuleIds)) as number[])
        : undefined;
    return {
        id,
        contentRevision: Number(row.contentRevision),
        feedId: row.feedId === null ? null : Number(row.feedId),
        feedTitle: String(row.feedTitle),
        feedSourceKind: row.feedSourceKind as FeedSourceKind,
        folderId: row.folderId === null ? null : Number(row.folderId),
        title: String(row.title),
        url,
        author: row.author === null ? null : String(row.author),
        publishedAt: row.publishedAt === null ? null : String(row.publishedAt),
        discoveredAt: String(row.discoveredAt),
        summary: String(row.summary),
        imageUrl:
            row.imageUrl === null
                ? null
                : telegramPostIdentity(url)
                  ? `/api/articles/${id}/telegram-media-preview`
                  : String(row.imageUrl),
        media: parseArticleMedia(row.mediaJson),
        feedContentHtml:
            row.feedContentHtml === null ? null : String(row.feedContentHtml),
        contentHtml: row.contentHtml === null ? null : String(row.contentHtml),
        contentSource:
            row.contentSource === "article" || row.contentSource === "feed"
                ? row.contentSource
                : null,
        extractionStatus: row.extractionStatus as Article["extractionStatus"],
        extractionError:
            row.extractionError === null ? null : String(row.extractionError),
        aiSummary: mapArticleAiSummary(row),
        isRead: toBoolean(row.isRead),
        isSaved: toBoolean(row.isSaved),
        ...(hiddenByRuleIds?.length ? { hiddenByRuleIds } : {}),
    };
}

function mapArticleAiSummary(row: Row): ArticleAiSummary | null {
    if (row.aiSummaryText === null || row.aiSummaryText === undefined) {
        return null;
    }
    return {
        text: String(row.aiSummaryText),
        promptId:
            row.aiSummaryPromptId === null
                ? null
                : String(row.aiSummaryPromptId),
        provider: row.aiSummaryProvider as AiProvider,
        model: String(row.aiSummaryModel),
        sourceKind: row.aiSummarySourceKind as AiArticleSourceKind,
        generatedAt: String(row.aiSummaryGeneratedAt),
        usage: {
            inputTokens:
                row.aiSummaryInputTokens === null
                    ? null
                    : Number(row.aiSummaryInputTokens),
            outputTokens:
                row.aiSummaryOutputTokens === null
                    ? null
                    : Number(row.aiSummaryOutputTokens),
        },
        grounding: null,
    };
}

export function mapStoredArticleAiSummary(
    row: Row,
): StoredArticleAiSummary | null {
    const summary = mapArticleAiSummary(row);
    if (!summary) {
        return null;
    }
    return {
        ...summary,
        sourceRevision: Number(row.aiSummarySourceRevision),
        promptVersion: Number(row.aiSummaryPromptVersion),
    };
}

export function mapStoredArticleAiTranslation(
    row: Row,
): StoredArticleAiTranslation | null {
    if (row.aiTranslationHtml === null || row.aiTranslationHtml === undefined) {
        return null;
    }
    return {
        html: String(row.aiTranslationHtml),
        language: String(row.aiTranslationLanguage),
        provider: row.aiTranslationProvider as AiProvider,
        model: String(row.aiTranslationModel),
        sourceKind: row.aiTranslationSourceKind as AiArticleSourceKind,
        sourceRevision: Number(row.aiTranslationSourceRevision),
        promptVersion: Number(row.aiTranslationPromptVersion),
        generatedAt: String(row.aiTranslationGeneratedAt),
        usage: {
            inputTokens:
                row.aiTranslationInputTokens === null
                    ? null
                    : Number(row.aiTranslationInputTokens),
            outputTokens:
                row.aiTranslationOutputTokens === null
                    ? null
                    : Number(row.aiTranslationOutputTokens),
        },
    };
}

const matchingHideRules = `SELECT arm.rule_id AS id
  FROM article_rule_matches arm
  JOIN rules hidden_rule ON hidden_rule.id = arm.rule_id
  WHERE arm.article_id = articles.id
    AND arm.feed_id = feeds.id
    AND hidden_rule.enabled = 1
    AND hidden_rule.action = 'hide'`;

const applicableKeepRules = `SELECT keep_rule.id
    FROM rules keep_rule
    WHERE keep_rule.user_id = feeds.user_id
      AND keep_rule.enabled = 1
      AND keep_rule.action = 'keep'
      AND (keep_rule.feed_id IS NULL OR keep_rule.feed_id = feeds.id)
      AND (
        keep_rule.folder_id IS NULL
        OR EXISTS (
          WITH RECURSIVE folder_tree(id) AS (
            SELECT id
            FROM folders
            WHERE id = keep_rule.folder_id AND user_id = keep_rule.user_id
            UNION ALL
            SELECT folders.id
            FROM folders
            JOIN folder_tree ON folders.parent_id = folder_tree.id
            WHERE folders.user_id = keep_rule.user_id
          )
          SELECT 1 FROM folder_tree WHERE id = feeds.folder_id
        )
      )`;

const matchingKeepRules = `SELECT 1
    FROM article_rule_matches keep_match
    JOIN rules matched_keep_rule ON matched_keep_rule.id = keep_match.rule_id
    WHERE keep_match.article_id = articles.id
      AND keep_match.feed_id = feeds.id
      AND matched_keep_rule.enabled = 1
      AND matched_keep_rule.action = 'keep'`;

export const visibleClause = `NOT EXISTS (${matchingHideRules})
    AND (NOT EXISTS (${applicableKeepRules}) OR EXISTS (${matchingKeepRules}))`;

// One keep match satisfies all applicable keep rules. A hide match still wins.
export const hiddenRuleIds = `(
    SELECT json_group_array(id ORDER BY id) FROM (
        ${matchingHideRules}
        UNION ALL
        ${applicableKeepRules} AND NOT EXISTS (${matchingKeepRules})
    )
)`;

const noSubscriptions = `NOT EXISTS (
    SELECT 1 FROM feeds WHERE source_id = feed_sources.id
)`;

export const incompleteSnapshot = `EXISTS (
    SELECT 1 FROM json_each(feed_sources.current_article_ids) AS entry
    LEFT JOIN articles ON articles.id = entry.value AND articles.source_id = feed_sources.id
    WHERE articles.id IS NULL
)`;

export function deleteOrphanSources(sqlite: Sqlite.Database): void {
    sqlite.transaction(() => {
        sqlite.exec(`
            DELETE FROM articles
            WHERE source_id IN (SELECT id FROM feed_sources WHERE ${noSubscriptions})
              AND NOT EXISTS (SELECT 1 FROM feed_articles WHERE article_id = articles.id)
              AND NOT EXISTS (SELECT 1 FROM saved_articles WHERE article_id = articles.id);

            DELETE FROM feed_sources
            WHERE ${noSubscriptions}
              AND NOT EXISTS (SELECT 1 FROM articles WHERE source_id = feed_sources.id);

            -- A refresh stops without a result when its last subscription goes away.
            UPDATE feed_sources SET refreshing = 0 WHERE refreshing = 1 AND ${noSubscriptions};

            -- A saved article can keep a source alive after pruning. A partial
            -- snapshot needs a full response when the next reader subscribes.
            UPDATE feed_sources
            SET current_article_ids = '[]', last_success_at = NULL,
                etag = NULL, last_modified = NULL
            WHERE ${noSubscriptions} AND ${incompleteSnapshot};
        `);
    })();
}
