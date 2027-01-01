import type {
    AiUsage,
    ArticleAiSummary,
    ArticleAiTranslation,
} from "../../../shared/ai.js";
import type { Article } from "../../../shared/types.js";
import type { SummaryRow } from "../../queries/article-fields.js";

export interface AiArticleRecord
    extends Pick<
        Article,
        | "id"
        | "title"
        | "url"
        | "author"
        | "media"
        | "contentHtml"
        | "feedContentHtml"
    > {
    revision: number;
    excerpt: string;
    currentSummary: { promptVersion: number; summary: ArticleAiSummary } | null;
}

export type AiArticleRow = Omit<AiArticleRecord, "media" | "currentSummary"> & {
    mediaJson: string | null;
} & ((SummaryRow & { promptVersion: number }) | { text: null });

export type TranslationRow = Omit<ArticleAiTranslation, "usage"> &
    AiUsage & { promptVersion: number };

export function mapTranslation({
    promptVersion,
    inputTokens,
    outputTokens,
    ...answer
}: TranslationRow) {
    const translation: ArticleAiTranslation = {
        ...answer,
        usage: { inputTokens, outputTokens },
    };
    return { promptVersion, translation };
}
