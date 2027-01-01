import type {
    AiArticleSourceKind,
    AiProvider,
    ArticleAiSummary,
    ArticleAiTranslation,
} from "../../../shared/ai.js";
import type { ArticleMedia } from "../../../shared/types.js";
import type { Row } from "../../sqlite.js";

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

export const articleSummaryColumns = `article_ai_summaries.prompt_id AS aiSummaryPromptId,
    article_ai_summaries.source_kind AS aiSummarySourceKind,
    article_ai_summaries.provider AS aiSummaryProvider,
    article_ai_summaries.model AS aiSummaryModel,
    article_ai_summaries.summary_text AS aiSummaryText,
    article_ai_summaries.input_tokens AS aiSummaryInputTokens,
    article_ai_summaries.output_tokens AS aiSummaryOutputTokens,
    article_ai_summaries.generated_at AS aiSummaryGeneratedAt`;

export function mapArticleAiSummary(row: Row): ArticleAiSummary | null {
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
