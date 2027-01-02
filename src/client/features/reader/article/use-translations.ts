import { isCancelledError, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { AiProvider } from "../../../../shared/ai";
import { ApiError } from "../../../../shared/api/error.js";
import type { Article } from "../../../../shared/types";
import { api } from "../../../api/api";
import { errorMessage } from "../../../ui/error-message.js";
import {
    type ArticleTranslationViewState,
    EMPTY_ARTICLE_TRANSLATION_STATE,
    settleTranslation,
    showOriginal,
} from "./article-ai-state";
import type { ArticleText } from "./article-content";
import { useArticlePanels } from "./use-article-panels";

const translations = ["enrichment", "translation"];

export function useArticleTranslations({
    active,
    textFor,
    language,
    provider,
}: {
    active: Article | null;
    textFor: (article: Article) => ArticleText;
    language: string | undefined;
    provider: AiProvider | undefined;
}) {
    const client = useQueryClient();
    const {
        read: translationFor,
        update,
        discard,
    } = useArticlePanels<ArticleTranslationViewState>(
        EMPTY_ARTICLE_TRANSLATION_STATE,
    );
    const clearTranslations = useCallback(() => {
        client.removeQueries({ queryKey: translations });
        discard();
    }, [client, discard]);
    const resetText = useCallback(
        (article: Article) => {
            client.removeQueries({ queryKey: [...translations, article.id] });
            update(article, showOriginal);
        },
        [client, update],
    );

    async function translate(article: Article) {
        const state = translationFor(article);
        if (state.kind === "translating") {
            return;
        }
        if (state.kind === "translated") {
            update(article, showOriginal);
            return;
        }
        const { source: sourceKind } = textFor(article);
        const { translation } = state;
        if (
            translation !== null &&
            translation.language === language &&
            translation.sourceKind === sourceKind
        ) {
            update(article, () => ({
                kind: "translated",
                translation,
            }));
            return;
        }
        update(article, ({ translation }) => ({
            kind: "translating",
            translation,
        }));
        try {
            const translation = await client.fetchQuery({
                queryKey: [
                    ...translations,
                    article.id,
                    article.contentRevision,
                    sourceKind,
                    language,
                ],
                queryFn: () =>
                    api.translateArticle(article.id, sourceKind, provider),
                staleTime: Infinity,
                retry: false,
            });
            // Changing the text or language cancels its pending query.
            const current =
                sourceKind === translation.sourceKind &&
                translation.language === language;
            update(article, (state) =>
                settleTranslation(state, { translation, current }),
            );
        } catch (caught) {
            if (isCancelledError(caught)) {
                return;
            }
            const configurationMissing =
                caught instanceof ApiError &&
                [
                    "AI_NOT_CONFIGURED",
                    "AI_KEY_MISSING",
                    "AI_CREDENTIAL_STORAGE_UNAVAILABLE",
                ].includes(caught.code ?? "");
            update(article, (state) =>
                settleTranslation(state, {
                    error: errorMessage(caught),
                    configurationMissing,
                }),
            );
        }
    }
    return {
        translationState: translationFor(active),
        toggleArticleTranslation: (article: Article) => void translate(article),
        clearTranslations,
        resetText,
    };
}
