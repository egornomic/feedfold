import { isCancelledError, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import {
    type AiSettings,
    type ArticleAiSummary,
    YOUTUBE_SUMMARY_PROVIDER,
} from "../../../../shared/ai";
import type { Article } from "../../../../shared/types";
import { api } from "../../../api/api";
import { errorMessage } from "../../../api/api-contract";
import { invalidateArticleSummaries } from "../../../library/queries";
import {
    type ArticleSummaryViewState,
    closeSummary,
    dropFeedTextSummary,
    EMPTY_ARTICLE_SUMMARY_STATE,
    settleSummary,
    startSummary,
} from "./article-ai-state";
import { useArticlePanels } from "./use-article-panels";

const summaries = ["enrichment", "summary"];
function summaryQueryKey(article: Article, promptId: string | null) {
    return [...summaries, promptId, article.id, article.contentRevision];
}

function outdatedSummary(
    state: ArticleSummaryViewState,
): ArticleSummaryViewState {
    return state.kind === "closed"
        ? EMPTY_ARTICLE_SUMMARY_STATE
        : { kind: "outdated", promptId: state.promptId, summary: null };
}

export function useArticleSummaries(
    active: Article | null,
    settings: AiSettings | undefined,
    fullContentVisible: boolean,
) {
    const client = useQueryClient();
    const {
        read: summaryFor,
        update,
        discard,
    } = useArticlePanels<ArticleSummaryViewState>(
        EMPTY_ARTICLE_SUMMARY_STATE,
        outdatedSummary,
    );

    const invalidatePrompts = useCallback(
        (ids: ReadonlySet<string | null>) => {
            if (!ids.size) {
                return;
            }
            for (const id of ids) {
                client.removeQueries({ queryKey: [...summaries, id] });
            }
            discard((state) => ids.has(state.promptId));
            invalidateArticleSummaries(client, ids);
        },
        [client, discard],
    );

    useEffect(() => {
        if (fullContentVisible && active?.extractionStatus === "complete") {
            update(active, dropFeedTextSummary);
        }
    }, [active, fullContentVisible, update]);

    async function generate(
        article: Article,
        promptId: string | null,
        regenerate: boolean,
    ) {
        const youtube = article.media?.provider === "youtube";
        const selected = settings?.features.articleSummary?.provider;
        const configured =
            youtube ||
            !!(
                settings?.credentialStorageAvailable &&
                settings.providers.some(
                    (option) => option.id === selected && option.configured,
                )
            );
        update(article, (state) => startSummary(state, promptId, configured));
        if (!configured) {
            return;
        }
        try {
            const summary = await client.fetchQuery({
                queryKey: summaryQueryKey(article, promptId),
                queryFn: () =>
                    api.summarizeArticle(
                        article.id,
                        promptId,
                        regenerate,
                        youtube ? YOUTUBE_SUMMARY_PROVIDER : selected,
                    ),
                staleTime: regenerate ? 0 : Infinity,
                retry: false,
            });
            update(article, (state) =>
                settleSummary(state, promptId, { summary }),
            );
        } catch (caught) {
            if (isCancelledError(caught)) {
                return;
            }
            update(article, (state) =>
                settleSummary(state, promptId, {
                    error: errorMessage(caught),
                }),
            );
        }
    }

    function runArticleSummaryPrompt(
        article: Article,
        promptId: string | null,
    ) {
        const state = summaryFor(article);
        if (state.promptId === promptId && state.kind === "loading") {
            return;
        }
        // This session's latest result is newer than the one saved with the article.
        const summary =
            (state.promptId === promptId ? state.summary : null) ??
            client.getQueryData<ArticleAiSummary>(
                summaryQueryKey(article, promptId),
            ) ??
            (article.aiSummary?.promptId === promptId
                ? article.aiSummary
                : null);
        if (summary) {
            update(article, () => ({
                kind: "ready",
                promptId,
                summary,
            }));
            return;
        }
        void generate(article, promptId, false);
    }

    function toggleArticleSummary(article: Article) {
        const state = summaryFor(article);
        if (
            state.kind !== "closed" &&
            state.kind !== "loading" &&
            state.promptId === null
        ) {
            update(article, closeSummary);
            return;
        }
        runArticleSummaryPrompt(article, null);
    }

    function regenerateArticleSummary(article: Article) {
        void generate(article, summaryFor(article).promptId, true);
    }

    return {
        summaryState: summaryFor(active),
        toggleArticleSummary,
        runArticleSummaryPrompt,
        regenerateArticleSummary,
        invalidatePrompts,
    };
}
