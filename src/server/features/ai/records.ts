import type {
    AiArticleSourceKind,
    AiProvider,
    ArticleAiSummary,
    ArticleAiTranslation,
} from "../../../shared/ai.js";
import type { ArticleMedia } from "../../../shared/types.js";
import { mapArticleAiSummary } from "../../queries/article-fields.js";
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
