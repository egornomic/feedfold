import type Sqlite from "better-sqlite3";
import type {
    AiArticleSourceKind,
    AiFeature,
    AiFeatureSetting,
    AiProvider,
    AiUsage,
} from "../../../shared/types.js";
import { publicXLinks } from "../../content/x-links.js";
import { now, type Row } from "../../sqlite.js";
import { parseArticleMedia } from "../articles/records.js";
import {
    type AiArticleRecord,
    articleSummaryColumns,
    mapStoredArticleAiSummary,
    mapStoredArticleAiTranslation,
    type StoredArticleAiSummary,
    type StoredArticleAiTranslation,
} from "./records.js";

// Publish a result only if this reader still owns the same revision.
const ownedRevision = `FROM library_articles JOIN articles ON articles.id = library_articles.article_id
    WHERE library_articles.user_id = ? AND articles.id = ? AND articles.content_revision = ?`;

const translationColumns = `prompt_version AS aiTranslationPromptVersion,
    target_language AS aiTranslationLanguage,
    source_kind AS aiTranslationSourceKind,
    provider AS aiTranslationProvider,
    model AS aiTranslationModel,
    translation_html AS aiTranslationHtml,
    input_tokens AS aiTranslationInputTokens,
    output_tokens AS aiTranslationOutputTokens,
    generated_at AS aiTranslationGeneratedAt`;

export class AiRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    getAiFeatureSetting(
        userId: number,
        feature: AiFeature,
    ): AiFeatureSetting | null {
        const row = this.sqlite
            .prepare(
                `SELECT provider, model
         FROM ai_feature_settings
         WHERE user_id = ? AND feature = ?`,
            )
            .get(userId, feature) as Row | undefined;
        if (!row) {
            return null;
        }
        return {
            provider: row.provider as AiProvider,
            model: String(row.model),
        };
    }

    setAiFeatureSetting(
        userId: number,
        feature: AiFeature,
        setting: AiFeatureSetting,
    ): AiFeatureSetting {
        this.sqlite
            .prepare(
                `INSERT INTO ai_feature_settings (user_id, feature, provider, model, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, feature) DO UPDATE SET
           provider = excluded.provider,
           model = excluded.model,
           updated_at = excluded.updated_at`,
            )
            .run(userId, feature, setting.provider, setting.model, now());
        return this.getAiFeatureSetting(userId, feature) as AiFeatureSetting;
    }

    listConfiguredAiProviders(
        userId: number,
        deviceId = "desktop",
    ): AiProvider[] {
        return (
            this.sqlite
                .prepare(
                    "SELECT provider FROM ai_credentials WHERE user_id = " +
                        "? AND device_id = ? ORDER BY provider",
                )
                .all(userId, deviceId) as Array<{ provider: AiProvider }>
        ).map((row) => row.provider);
    }

    getEncryptedAiCredential(
        userId: number,
        provider: AiProvider,
        deviceId = "desktop",
    ): string | null {
        const row = this.sqlite
            .prepare(
                `SELECT encrypted_api_key AS encryptedApiKey
         FROM ai_credentials WHERE user_id = ? AND provider = ? AND device_id = ?`,
            )
            .get(userId, provider, deviceId) as
            | { encryptedApiKey: string }
            | undefined;
        return row?.encryptedApiKey ?? null;
    }

    setEncryptedAiCredential(
        userId: number,
        provider: AiProvider,
        encryptedApiKey: string,
        deviceId = "desktop",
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
        deviceId = "desktop",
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

    deleteDefaultArticleSummaries(userId: number): void {
        this.sqlite
            .prepare(
                `DELETE FROM article_ai_summaries
         WHERE prompt_id IS NULL AND user_id = ?`,
            )
            .run(userId);
    }

    deleteCustomPromptArticleSummaries(
        userId: number,
        promptIds: Iterable<string>,
    ): void {
        const deleteSummaries = this.sqlite.prepare(
            `DELETE FROM article_ai_summaries
       WHERE prompt_id = ? AND user_id = ?`,
        );
        for (const promptId of promptIds) {
            deleteSummaries.run(promptId, userId);
        }
    }

    deleteArticleTranslations(userId: number): void {
        this.sqlite
            .prepare(
                `DELETE FROM article_ai_translations
         WHERE user_id = ?`,
            )
            .run(userId);
    }

    getArticleForAi(userId: number, id: number): AiArticleRecord | null {
        const row = this.sqlite
            .prepare(
                `SELECT articles.id,
                articles.content_revision AS revision,
                articles.title,
                articles.url,
                articles.author,
                articles.media_json AS mediaJson,
                articles.content_html AS contentHtml,
                articles.feed_content_html AS feedContentHtml,
                articles.summary AS excerpt,
                article_ai_summaries.prompt_version AS aiSummaryPromptVersion,
                ${articleSummaryColumns}
         FROM library_articles
         JOIN articles ON articles.id = library_articles.article_id
         LEFT JOIN article_ai_summaries
           ON article_ai_summaries.article_id = articles.id
          AND article_ai_summaries.user_id = library_articles.user_id
         WHERE articles.id = ? AND library_articles.user_id = ?`,
            )
            .get(id, userId) as Row | undefined;
        if (!row) {
            return null;
        }
        return {
            id: Number(row.id),
            revision: Number(row.revision),
            title: String(row.title),
            url: row.url === null ? null : String(row.url),
            author: row.author === null ? null : String(row.author),
            media: parseArticleMedia(row.mediaJson),
            contentHtml:
                row.contentHtml === null ? null : String(row.contentHtml),
            feedContentHtml:
                row.feedContentHtml === null
                    ? null
                    : String(row.feedContentHtml),
            excerpt: String(row.excerpt),
            currentSummary: mapStoredArticleAiSummary(row),
        };
    }

    isCurrentArticle(userId: number, id: number, revision: number): boolean {
        return !!this.sqlite
            .prepare(`SELECT 1 ${ownedRevision}`)
            .get(userId, id, revision);
    }

    saveArticleAiSummary(
        userId: number,
        id: number,
        sourceRevision: number,
        input: {
            promptVersion: number;
            promptId: string | null;
            sourceKind: AiArticleSourceKind;
            provider: AiProvider;
            model: string;
            text: string;
            usage: AiUsage;
        },
    ): StoredArticleAiSummary | null {
        const row = this.sqlite
            .prepare(
                `INSERT OR REPLACE INTO article_ai_summaries (
                    user_id, article_id, prompt_version, prompt_id, source_kind, provider, model,
                    summary_text, input_tokens, output_tokens, generated_at
                 )
                 SELECT user_id, article_id, ?, ?, ?, ?, ?, ?, ?, ?, ? ${ownedRevision}
                 RETURNING prompt_version AS aiSummaryPromptVersion, ${articleSummaryColumns}`,
            )
            .get(
                input.promptVersion,
                input.promptId,
                input.sourceKind,
                input.provider,
                input.model,
                publicXLinks(input.text),
                input.usage.inputTokens,
                input.usage.outputTokens,
                now(),
                userId,
                id,
                sourceRevision,
            ) as Row | undefined;
        return row ? mapStoredArticleAiSummary(row) : null;
    }

    getArticleAiTranslation(
        userId: number,
        id: number,
        language: string,
        sourceKind: AiArticleSourceKind,
    ): StoredArticleAiTranslation | null {
        const row = this.sqlite
            .prepare(
                `SELECT ${translationColumns}
         FROM article_ai_translations
         WHERE article_id = ?
           AND user_id = ?
           AND target_language = ?
           AND source_kind = ?`,
            )
            .get(id, userId, language, sourceKind) as Row | undefined;
        return row ? mapStoredArticleAiTranslation(row) : null;
    }

    saveArticleAiTranslation(
        userId: number,
        id: number,
        sourceRevision: number,
        input: {
            promptVersion: number;
            language: string;
            sourceKind: AiArticleSourceKind;
            provider: AiProvider;
            model: string;
            html: string;
            usage: AiUsage;
        },
    ): StoredArticleAiTranslation | null {
        const row = this.sqlite
            .prepare(
                `INSERT OR REPLACE INTO article_ai_translations (
                    user_id, article_id, target_language, source_kind, prompt_version, provider,
                    model, translation_html, input_tokens, output_tokens, generated_at
                 )
                 SELECT user_id, article_id, ?, ?, ?, ?, ?, ?, ?, ?, ? ${ownedRevision}
                 RETURNING ${translationColumns}`,
            )
            .get(
                input.language,
                input.sourceKind,
                input.promptVersion,
                input.provider,
                input.model,
                publicXLinks(input.html),
                input.usage.inputTokens,
                input.usage.outputTokens,
                now(),
                userId,
                id,
                sourceRevision,
            ) as Row | undefined;
        return row ? mapStoredArticleAiTranslation(row) : null;
    }
}
