import { telegramPostIdentity } from "../../shared/telegram.js";
import type {
    AiArticleSourceKind,
    AiProvider,
    Article,
    ArticleAiSummary,
    ArticleAiTranslation,
    ArticleMedia,
    FeedEntryDate,
    FeedSourceKind,
    WebFeedConfig,
} from "../../shared/types.js";
import type { XPostKind } from "../../shared/x.js";

export type FeedRecord = {
    id: number;
    feedUrl: string;
    etag: string | null;
} & (
    | { sourceKind: "published"; webConfig: null }
    | { sourceKind: "web"; webConfig: WebFeedConfig }
);

export type RefreshCandidate = FeedRecord & { feedIds: number[] };

export interface ParsedArticle extends FeedEntryDate {
    externalId: string;
    title: string;
    url: string | null;
    author: string | null;
    summary: string;
    imageUrl: string | null;
    media?: ArticleMedia | null;
    xPostKind?: XPostKind;
    xQuotedId?: string | null;
    xThreadId?: string | null;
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

export interface ExtractionJob extends ExtractionRecord {
    attempt: number;
}

export type ExtractionOutcome = {
    contentHtml: string | null;
    imageUrl: string | null;
    contentSource: "article" | null;
    status: "complete" | "failed";
    error: string | null;
};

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
    promptVersion: number;
}

export interface StoredArticleAiTranslation extends ArticleAiTranslation {
    promptVersion: number;
}

export type Row = Record<string, unknown>;

export const WEB_FEED_POLL_INTERVAL_MINUTES = 180;

export const folderBranchSql = `WITH RECURSIVE folder_tree(id) AS (
    SELECT id FROM folders WHERE id = ? AND user_id = ?
    UNION ALL
    SELECT folders.id FROM folders JOIN folder_tree ON folders.parent_id = folder_tree.id
    WHERE folders.user_id = ?
) SELECT id FROM folder_tree`;

export function now(): string {
    return new Date().toISOString();
}

export function toBoolean(value: unknown): boolean {
    return value === 1;
}

export function parseArticleMedia(value: unknown): ArticleMedia | null {
    return value === null ? null : (JSON.parse(String(value)) as ArticleMedia);
}

export function mapArticle(row: Row): Article {
    const id = Number(row.id);
    const url = row.url === null ? null : String(row.url);
    const hiddenByRuleIds = row.hiddenByRuleIds
        ? (JSON.parse(String(row.hiddenByRuleIds)) as number[])
        : undefined;
    return {
        id,
        ...(row.storyId ? { storyId: Number(row.storyId) } : {}),
        ...(row.xPostKind ? { xPostKind: row.xPostKind as XPostKind } : {}),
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
        ...(row.memberships
            ? {
                  memberships: (
                      JSON.parse(String(row.memberships)) as {
                          feedId: number;
                          visible: number;
                      }[]
                  ).map(({ feedId, visible }) => ({
                      feedId,
                      visible: toBoolean(visible),
                  })),
              }
            : {}),
    };
}

export const articleSummaryColumns = `article_ai_summaries.prompt_id AS aiSummaryPromptId,
    article_ai_summaries.source_kind AS aiSummarySourceKind,
    article_ai_summaries.provider AS aiSummaryProvider,
    article_ai_summaries.model AS aiSummaryModel,
    article_ai_summaries.summary_text AS aiSummaryText,
    article_ai_summaries.input_tokens AS aiSummaryInputTokens,
    article_ai_summaries.output_tokens AS aiSummaryOutputTokens,
    article_ai_summaries.generated_at AS aiSummaryGeneratedAt`;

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
        promptVersion: Number(row.aiSummaryPromptVersion),
    };
}

export function mapStoredArticleAiTranslation(
    row: Row,
): StoredArticleAiTranslation {
    return {
        html: String(row.aiTranslationHtml),
        language: String(row.aiTranslationLanguage),
        provider: row.aiTranslationProvider as AiProvider,
        model: String(row.aiTranslationModel),
        sourceKind: row.aiTranslationSourceKind as AiArticleSourceKind,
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

const matchingHideRules = (articleId: string) => `SELECT arm.rule_id AS id
  FROM article_rule_matches arm
  JOIN rules hidden_rule ON hidden_rule.id = arm.rule_id
  WHERE arm.article_id = ${articleId}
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

const matchingKeepRules = (articleId: string) => `SELECT 1
    FROM article_rule_matches keep_match
    JOIN rules matched_keep_rule ON matched_keep_rule.id = keep_match.rule_id
    WHERE keep_match.article_id = ${articleId}
      AND keep_match.feed_id = feeds.id
      AND matched_keep_rule.enabled = 1
      AND matched_keep_rule.action = 'keep'`;

// Folder ancestry depends only on the subscription. SQLite builds this
// set once per query, even when a feed has thousands of articles.
const feedsWithKeepRules = `SELECT feeds.id FROM feeds
    WHERE feeds.user_id = @userId AND EXISTS (${applicableKeepRules})`;

export const visibleClause = `NOT EXISTS (${matchingHideRules("feed_articles.article_id")})
    AND (feeds.id NOT IN (${feedsWithKeepRules}) OR EXISTS (${matchingKeepRules("feed_articles.article_id")}))`;

// One keep match satisfies all applicable keep rules. A hide match still wins.
export const hiddenRuleIds = `(
    SELECT json_group_array(id ORDER BY id) FROM (
        ${matchingHideRules("articles.id")}
        UNION ALL
        ${applicableKeepRules} AND NOT EXISTS (${matchingKeepRules("articles.id")})
    )
)`;
