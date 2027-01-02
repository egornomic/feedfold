import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Article, BootstrapData } from "../../../shared/types";
import { api } from "../../api/api";
import { readerKeys } from "../../library/cache";
import { errorMessage } from "../../ui/error-message.js";
import { articleSettingsInvalidation } from "./article/article-ai-state";
import { articleText, type FullTextRequest } from "./article/article-content";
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
        () => new Map<number, FullTextRequest>(),
    );
    const fullTextRequest = article && fullContentRequests.get(article.id);
    const textFor = useCallback(
        (row: Article) => articleText(row, fullContentRequests.get(row.id)),
        [fullContentRequests],
    );
    const { invalidatePrompts, ...summaries } = useArticleSummaries(
        article,
        bootstrap?.aiSettings,
        !!article && textFor(article).source === "full",
    );
    const { clearTranslations, resetText, ...translations } =
        useArticleTranslations({
            active: article,
            textFor,
            language: bootstrap?.settings.translationLanguage,
            provider: bootstrap?.aiSettings.features.articleSummary?.provider,
        });

    const setFullTextRequest = useCallback(
        (id: number, request: FullTextRequest | undefined) => {
            setFullContentRequests((current) => {
                const next = new Map(current);
                if (request) {
                    next.set(id, request);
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
        setFullContentRequests(
            new Map(
                article && fullTextRequest
                    ? [[article.id, fullTextRequest]]
                    : [],
            ),
        );
        clearTranslations();
    }, [listKey, article, fullTextRequest, clearTranslations]);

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
            const { fullContent } = textFor(article);
            if (fullContent === "unavailable" || fullContent === "loading") {
                return;
            }
            resetText(article);
            if (fullContent === "visible" || fullContent === "cached") {
                setFullTextRequest(
                    article.id,
                    fullContent === "cached" ? "requested" : undefined,
                );
                return;
            }
            // The publisher can finish before the reader receives the initial reply.
            setFullTextRequest(article.id, "sending");
            try {
                const extracted = await api.loadFullContent(article.id);
                client.setQueryData(readerKeys.article(article.id), extracted);
                setFullContentRequests((current) =>
                    current.get(article.id) === "sending"
                        ? new Map(current).set(article.id, "requested")
                        : current,
                );
            } catch (caught) {
                setFullTextRequest(article.id, undefined);
                toast(
                    `Could not load the full article: ${errorMessage(caught)}`,
                );
            }
        },
        [client, textFor, setFullTextRequest, resetText],
    );

    return {
        textFor,
        toggleFullContent,
        ...summaries,
        ...translations,
    };
}

export type ArticleEnrichmentController = ReturnType<
    typeof useArticleEnrichment
>;
