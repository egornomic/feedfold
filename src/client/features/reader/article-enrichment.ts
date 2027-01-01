import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Article, BootstrapData } from "../../../shared/types";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { readerKeys } from "../../library/cache";
import { articleSettingsInvalidation } from "./article/article-ai-state";
import { articleText } from "./article/article-content";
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
    const [fullContentRequests, setFullContentRequests] = useState(
        () => new Set<number>(),
    );
    const showFullContent =
        article !== null && fullContentRequests.has(article.id);
    const { invalidatePrompts, ...summaries } = useArticleSummaries(
        article,
        bootstrap?.aiSettings,
        !!article && articleText(article, showFullContent).source === "full",
    );
    const { clearTranslations, resetText, ...translations } =
        useArticleTranslations({
            active: article,
            fullContentRequests,
            language: bootstrap?.settings.translationLanguage,
            provider: bootstrap?.aiSettings.features.articleSummary?.provider,
        });

    const setShowFullContent = useCallback((id: number, visible: boolean) => {
        setFullContentRequests((current) => {
            const next = new Set(current);
            if (visible) {
                next.add(id);
            } else {
                next.delete(id);
            }
            return next;
        });
    }, []);
    const previousList = useRef(listKey);
    useEffect(() => {
        const previous = previousList.current;
        previousList.current = listKey;
        // Loading the first list around a direct link does not start a new reading session.
        if (previous === undefined || previous === listKey) {
            return;
        }
        setFullContentRequests(
            new Set(article && showFullContent ? [article.id] : []),
        );
        clearTranslations();
    }, [listKey, article, showFullContent, clearTranslations]);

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
            const { fullContent } = articleText(
                article,
                fullContentRequests.has(article.id),
            );
            if (fullContent === "unavailable" || fullContent === "loading") {
                return;
            }
            resetText(article);
            setShowFullContent(article.id, fullContent !== "visible");
            if (fullContent === "visible" || fullContent === "cached") {
                return;
            }
            try {
                const extracted = await api.loadFullContent(article.id);
                client.setQueryData(readerKeys.article(article.id), extracted);
            } catch (caught) {
                setShowFullContent(article.id, false);
                toast(
                    `Could not load the full article: ${errorMessage(caught)}`,
                );
            }
        },
        [client, fullContentRequests, setShowFullContent, resetText],
    );

    return {
        showFullContent,
        toggleFullContent,
        ...summaries,
        ...translations,
    };
}

export type ArticleEnrichmentController = ReturnType<
    typeof useArticleEnrichment
>;
