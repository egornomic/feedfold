import type { AiUsage, ArticleAiSummary } from "../../shared/ai.js";
import type { YouTubeMedia } from "../../shared/youtube.js";

export function parseArticleMedia(value: string | null): YouTubeMedia | null {
    return value === null ? null : (JSON.parse(value) as YouTubeMedia);
}

// The same projection is used in the reader, when generating answers and after a save.
export type SummaryRow = Omit<ArticleAiSummary, "usage" | "grounding"> &
    AiUsage;

export const articleSummaryColumns = `article_ai_summaries.prompt_id AS promptId,
    article_ai_summaries.source_kind AS sourceKind,
    article_ai_summaries.provider, article_ai_summaries.model,
    article_ai_summaries.summary_text AS text,
    article_ai_summaries.input_tokens AS inputTokens,
    article_ai_summaries.output_tokens AS outputTokens,
    article_ai_summaries.generated_at AS generatedAt`;

export function mapArticleAiSummary(row: SummaryRow): ArticleAiSummary {
    return {
        text: row.text,
        promptId: row.promptId,
        provider: row.provider,
        model: row.model,
        sourceKind: row.sourceKind,
        generatedAt: row.generatedAt,
        usage: { inputTokens: row.inputTokens, outputTokens: row.outputTokens },
        grounding: null,
    };
}
