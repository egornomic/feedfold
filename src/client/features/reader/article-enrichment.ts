import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Article, BootstrapData } from "../../../shared/types";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { readerKeys } from "../../library/queries";
import { articleSettingsInvalidation } from "./article/article-ai-state";
import { fullContentToggleAction } from "./article/article-content";
import { useArticleSummaries } from "./article/use-summaries";
import { useArticleTranslations } from "./article/use-translations";

interface ArticleEnrichmentOptions {
    article: Article | null;
    listKey: string | undefined;
    bootstrap: BootstrapData | null;
}

export function useArticleEnrichment({
    article,
    listKey,
    bootstrap,
}: ArticleEnrichmentOptions) {
    const client = useQueryClient();
    const [fullContentVisibleIds, setFullContentVisibleIds] = useState(
        () => new Set<number>(),
    );
    const fullContentVisible =
        article !== null && fullContentVisibleIds.has(article.id);
    const { invalidatePrompts, ...summaries } = useArticleSummaries(
        article,
        bootstrap?.aiSettings,
        fullContentVisible,
    );
    const { clearTranslations, resetText, ...translations } =
        useArticleTranslations({
            active: article,
            fullContentVisibleIds,
            language: bootstrap?.settings.translationLanguage,
            provider: bootstrap?.aiSettings.features.articleSummary?.provider,
        });

    const setFullContentVisible = useCallback(
        (id: number, visible: boolean) => {
            setFullContentVisibleIds((current) => {
                const next = new Set(current);
                if (visible) {
                    next.add(id);
                } else {
                    next.delete(id);
                }
                return next;
            });
        },
        [],
    );
    const previousList = useRef(listKey);
    useEffect(() => {
        const previous = previousList.current;
        previousList.current = listKey;
        // Loading the first list around a direct link does not start a new reading session.
        if (previous === undefined || previous === listKey) {
            return;
        }
        setFullContentVisibleIds(
            new Set(article && fullContentVisible ? [article.id] : []),
        );
        clearTranslations();
    }, [listKey, article, fullContentVisible, clearTranslations]);

    useEffect(
        () => () => client.removeQueries({ queryKey: ["enrichment"] }),
        [client],
    );

    const settings = bootstrap?.settings;
    const previousSettings = useRef(settings);
    useEffect(() => {
        const previous = previousSettings.current;
        previousSettings.current = settings;
        if (!previous || !settings || previous === settings) {
            return;
        }
        const { resetTranslationState, invalidatedSummaryPromptIds } =
            articleSettingsInvalidation(previous, settings);
        if (resetTranslationState) {
            clearTranslations();
        }
        invalidatePrompts(invalidatedSummaryPromptIds);
    }, [settings, clearTranslations, invalidatePrompts]);

    const toggleFullContent = useCallback(
        async (article: Article) => {
            if (!article.url || article.media) {
                return;
            }
            const action = fullContentToggleAction(
                article,
                fullContentVisibleIds.has(article.id),
            );
            if (action === "wait") {
                return;
            }
            resetText(article);
            setFullContentVisible(article.id, action !== "hide");
            if (action !== "load") {
                return;
            }
            try {
                const extracted = await api.loadFullContent(article.id);
                client.setQueryData(readerKeys.article(article.id), extracted);
            } catch (caught) {
                setFullContentVisible(article.id, false);
                toast(
                    `Could not load the full article: ${errorMessage(caught)}`,
                );
            }
        },
        [client, fullContentVisibleIds, setFullContentVisible, resetText],
    );

    return {
        fullContentVisible,
        toggleFullContent,
        ...summaries,
        ...translations,
    };
}

export type ArticleEnrichmentController = ReturnType<
    typeof useArticleEnrichment
>;
