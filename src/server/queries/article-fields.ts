import type {
    AiArticleSourceKind,
    AiProvider,
    ArticleAiSummary,
} from "../../shared/ai.js";
import type { ArticleMedia } from "../../shared/types.js";
import type { Row } from "../sqlite.js";

export function parseArticleMedia(value: unknown): ArticleMedia | null {
    return value === null ? null : (JSON.parse(String(value)) as ArticleMedia);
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
