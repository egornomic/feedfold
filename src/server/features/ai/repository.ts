import type Sqlite from "better-sqlite3";
import type {
    AiArticleSourceKind,
    AiModelSelection,
    AiProvider,
    ArticleAiSummary,
    ArticleAiTranslation,
} from "../../../shared/ai.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import {
    articleSummaryColumns,
    mapArticleAiSummary,
    parseArticleMedia,
    type SummaryRow,
} from "../../queries/article-fields.js";
import { now } from "../../sqlite.js";
import {
    type AiArticleRecord,
    type AiArticleRow,
    mapTranslation,
    type TranslationRow,
} from "./records.js";

type SourceRevision = { userId: number; id: number; revision: number };

// Publish a result only if this reader still owns the same revision.
const ownedRevision = `FROM library_articles JOIN articles ON articles.id = library_articles.article_id
    WHERE library_articles.user_id = @userId AND articles.id = @id AND articles.content_revision = @revision`;

const translationColumns = `prompt_version AS promptVersion, target_language AS language,
    source_kind AS sourceKind, provider, model, translation_html AS html,
    input_tokens AS inputTokens, output_tokens AS outputTokens, generated_at AS generatedAt`;

export class AiRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly xMirrors: XMirrors,
    ) {}

    selectedModel(userId: number): AiModelSelection | null {
        return (
            this.sqlite
                .prepare<[number], AiModelSelection>(
                    "SELECT provider, model FROM ai_feature_settings WHERE user_id = ? AND feature = 'article_summary'",
                )
                .get(userId) ?? null
        );
    }

    setModel(userId: number, setting: AiModelSelection): void {
        this.sqlite
            .prepare(`
                INSERT INTO ai_feature_settings (user_id, feature, provider, model, updated_at)
                VALUES (?, 'article_summary', ?, ?, ?)
                ON CONFLICT(user_id, feature) DO UPDATE SET
                    provider = excluded.provider, model = excluded.model, updated_at = excluded.updated_at
            `)
            .run(userId, setting.provider, setting.model, now());
    }

    listConfiguredAiProviders(userId: number, deviceId: string): AiProvider[] {
        return this.sqlite
            .prepare<[number, string], AiProvider>(
                "SELECT provider FROM ai_credentials WHERE user_id = ? AND device_id = ? ORDER BY provider",
            )
            .pluck()
            .all(userId, deviceId);
    }

    getEncryptedAiCredential(
        userId: number,
        provider: AiProvider,
        deviceId: string,
    ): string | null {
        return (
            this.sqlite
                .prepare<[number, AiProvider, string], string>(
                    "SELECT encrypted_api_key FROM ai_credentials WHERE user_id = ? AND provider = ? AND device_id = ?",
                )
                .pluck()
                .get(userId, provider, deviceId) ?? null
        );
    }

    setEncryptedAiCredential(
        userId: number,
        provider: AiProvider,
        encryptedApiKey: string,
        deviceId: string,
    ): void {
        const timestamp = now();
        this.sqlite
            .prepare(
                `INSERT INTO ai_credentials (
           user_id, provider, encrypted_api_key, device_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id, provider) DO UPDATE SET
           encrypted_api_key = excluded.encrypted_api_key,
           updated_at = excluded.updated_at`,
            )
            .run(
                userId,
                provider,
                encryptedApiKey,
                deviceId,
                timestamp,
                timestamp,
            );
    }

    deleteAiCredential(
        userId: number,
        provider: AiProvider,
        deviceId: string,
    ): void {
        this.sqlite
            .prepare(
                "DELETE FROM ai_credentials WHERE user_id = ? AND provider = ? AND device_id = ?",
            )
            .run(userId, provider, deviceId);
    }

    deleteDeviceAiCredentials(userId: number, deviceId: string): void {
        this.sqlite
            .prepare(
                "DELETE FROM ai_credentials WHERE user_id = ? AND device_id = ?",
            )
            .run(userId, deviceId);
    }

    getArticleForAi(userId: number, id: number): AiArticleRecord | null {
        const row = this.sqlite
            .prepare<[number, number], AiArticleRow>(
                `SELECT articles.id,
                articles.content_revision AS revision,
                articles.title,
                articles.url,
                articles.author,
                articles.media_json AS mediaJson,
                articles.content_html AS contentHtml,
                articles.feed_content_html AS feedContentHtml,
                articles.summary AS excerpt,
                article_ai_summaries.prompt_version AS promptVersion,
                ${articleSummaryColumns}
         FROM library_articles
         JOIN articles ON articles.id = library_articles.article_id
         LEFT JOIN article_ai_summaries
           ON article_ai_summaries.article_id = articles.id
          AND article_ai_summaries.user_id = library_articles.user_id
         WHERE articles.id = ? AND library_articles.user_id = ?`,
            )
            .get(id, userId);
        if (!row) {
            return null;
        }
        return {
            id: row.id,
            revision: row.revision,
            title: row.title,
            url: row.url,
            author: row.author,
            media: parseArticleMedia(row.mediaJson),
            contentHtml: row.contentHtml,
            feedContentHtml: row.feedContentHtml,
            excerpt: row.excerpt,
            currentSummary:
                row.text === null
                    ? null
                    : {
                          promptVersion: row.promptVersion,
                          summary: mapArticleAiSummary(row),
                      },
        };
    }

    isCurrentArticle(userId: number, id: number, revision: number): boolean {
        return !!this.sqlite
            .prepare(`SELECT 1 ${ownedRevision}`)
            .get({ userId, id, revision });
    }

    saveArticleAiSummary(
        userId: number,
        id: number,
        revision: number,
        input: Omit<ArticleAiSummary, "generatedAt" | "grounding"> & {
            promptVersion: number;
        },
    ): ArticleAiSummary | null {
        const row = this.sqlite
            .prepare<
                SourceRevision & SummaryRow & { promptVersion: number },
                SummaryRow
            >(
                `INSERT OR REPLACE INTO article_ai_summaries (
                    user_id, article_id, prompt_version, prompt_id, source_kind, provider, model,
                    summary_text, input_tokens, output_tokens, generated_at
                 )
                 SELECT user_id, article_id, @promptVersion, @promptId, @sourceKind, @provider, @model,
                        @text, @inputTokens, @outputTokens, @generatedAt
                 ${ownedRevision}
                 RETURNING ${articleSummaryColumns}`,
            )
            .get({
                ...input,
                ...input.usage,
                text: this.xMirrors.publicLinks(input.text),
                userId,
                id,
                revision,
                generatedAt: now(),
            });
        return row ? mapArticleAiSummary(row) : null;
    }

    getArticleAiTranslation(
        userId: number,
        id: number,
        language: string,
        sourceKind: AiArticleSourceKind,
    ) {
        const row = this.sqlite
            .prepare<
                [number, number, string, AiArticleSourceKind],
                TranslationRow
            >(
                `SELECT ${translationColumns}
         FROM article_ai_translations
         WHERE article_id = ?
           AND user_id = ?
           AND target_language = ?
           AND source_kind = ?`,
            )
            .get(id, userId, language, sourceKind);
        return row ? mapTranslation(row) : null;
    }

    saveArticleAiTranslation(
        userId: number,
        id: number,
        revision: number,
        input: Omit<ArticleAiTranslation, "generatedAt"> & {
            promptVersion: number;
        },
    ): ArticleAiTranslation | null {
        const row = this.sqlite
            .prepare<SourceRevision & TranslationRow, TranslationRow>(
                `INSERT OR REPLACE INTO article_ai_translations (
                    user_id, article_id, target_language, source_kind, prompt_version, provider,
                    model, translation_html, input_tokens, output_tokens, generated_at
                 )
                 SELECT user_id, article_id, @language, @sourceKind, @promptVersion, @provider, @model,
                        @html, @inputTokens, @outputTokens, @generatedAt
                 ${ownedRevision}
                 RETURNING ${translationColumns}`,
            )
            .get({
                ...input,
                ...input.usage,
                html: this.xMirrors.publicLinks(input.html),
                userId,
                id,
                revision,
                generatedAt: now(),
            });
        return row ? mapTranslation(row).translation : null;
    }
}
