import { isCancelledError, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    type AiSettings,
    type ArticleAiSummary,
    YOUTUBE_SUMMARY_PROVIDER,
} from "../../../shared/ai";
import type {
    AppSettings,
    Article,
    BootstrapData,
} from "../../../shared/types";
import { api } from "../../api/api";
import { ApiError, errorMessage } from "../../api/api-contract";
import { useRequestMutation } from "../../api/use-request-mutation";
import { invalidateArticleSummaries, readerKeys } from "../../library/queries";
import type { LibraryData } from "../../library/use-library";
import {
    type ArticleSummaryViewState,
    type ArticleTranslationViewState,
    closeSummary,
    dropFeedTextSummary,
    EMPTY_ARTICLE_SUMMARY_STATE,
    EMPTY_ARTICLE_TRANSLATION_STATE,
    settleSummary,
    settleTranslation,
    showOriginal,
    startSummary,
} from "./article/article-ai-state";
import {
    articleTranslationSourceKind,
    fullContentToggleAction,
} from "./article/article-content";
import type { ArticleQueueController } from "./article-queue";
import { articleSettingsInvalidation } from "./reader-state";

interface ArticleEnrichmentOptions {
    bootstrap: BootstrapData | null;
    queue: ArticleQueueController;
    dataResource: LibraryData;
    showToast: (message: string) => void;
}

function summaryQueryKey(article: Article, promptId: string | null) {
    return [
        "enrichment",
        "summary",
        promptId,
        article.id,
        article.contentRevision,
    ];
}

function outdatedSummary(
    state: ArticleSummaryViewState,
): ArticleSummaryViewState {
    return state.kind === "closed"
        ? EMPTY_ARTICLE_SUMMARY_STATE
        : { kind: "outdated", promptId: state.promptId, summary: null };
}

function useArticlePanels<T>(empty: T, outdated?: (state: T) => T) {
    const [panels, setPanels] = useState(
        () => new Map<number, { revision: number; state: T }>(),
    );
    const read = useCallback(
        (article: Article | null) => {
            const panel = article && panels.get(article.id);
            if (!panel) {
                return empty;
            }
            return panel.revision === article.contentRevision
                ? panel.state
                : (outdated?.(panel.state) ?? empty);
        },
        [panels, empty, outdated],
    );
    const update = useCallback(
        (article: Article, transition: (state: T) => T) => {
            const { id, contentRevision: revision } = article;
            setPanels((current) => {
                const panel = current.get(id);
                if (panel && panel.revision > revision) {
                    return current;
                }
                const previous =
                    panel?.revision === revision ? panel.state : empty;
                const state = transition(previous);
                return state === previous
                    ? current
                    : new Map(current).set(id, { revision, state });
            });
        },
        [empty],
    );
    return [read, update, setPanels] as const;
}

export function useArticleEnrichment({
    bootstrap,
    queue,
    dataResource,
    showToast,
}: ArticleEnrichmentOptions) {
    const client = useQueryClient();
    const { run: mutateRequest } = useRequestMutation();
    const [fullContentVisibleIds, setFullContentVisibleIds] = useState<
        Set<number>
    >(() => new Set());
    const [summaryFor, updateArticleSummaryState, setArticleSummaryStates] =
        useArticlePanels<ArticleSummaryViewState>(
            EMPTY_ARTICLE_SUMMARY_STATE,
            outdatedSummary,
        );
    const [
        translationFor,
        updateArticleTranslationState,
        setArticleTranslationStates,
    ] = useArticlePanels<ArticleTranslationViewState>(
        EMPTY_ARTICLE_TRANSLATION_STATE,
    );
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
    const invalidate = useCallback(
        (
            ...scope: ["summary", (string | null)?] | ["translation", number?]
        ) => {
            const queryKey = ["enrichment", ...scope];
            void client.cancelQueries({ queryKey });
            client.removeQueries({ queryKey });
        },
        [client],
    );
    const article = queue.activeArticle;
    const fullContentVisible =
        article !== null && fullContentVisibleIds.has(article.id);
    const previousList = useRef(queue.listKey);
    useEffect(() => {
        if (previousList.current === queue.listKey) {
            return;
        }
        previousList.current = queue.listKey;
        // A direct link can open before its surrounding list arrives.
        setFullContentVisibleIds(
            new Set(article && fullContentVisible ? [article.id] : []),
        );
        invalidate("translation");
        setArticleTranslationStates(new Map());
    }, [
        invalidate,
        queue.listKey,
        article,
        fullContentVisible,
        setArticleTranslationStates,
    ]);

    useEffect(
        () => () => {
            invalidate("summary");
            invalidate("translation");
        },
        [invalidate],
    );

    useEffect(() => {
        if (fullContentVisible && article?.extractionStatus === "complete") {
            updateArticleSummaryState(article, dropFeedTextSummary);
        }
    }, [article, fullContentVisible, updateArticleSummaryState]);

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
            invalidate("translation", article.id);
            updateArticleTranslationState(article, showOriginal);
            setFullContentVisible(article.id, action !== "hide");
            if (action !== "load") {
                return;
            }
            try {
                const extracted = await mutateRequest(() =>
                    api.loadFullContent(article.id),
                );
                client.setQueryData(readerKeys.article(article.id), extracted);
            } catch (caught) {
                setFullContentVisible(article.id, false);
                showToast(
                    `Could not load the full article: ${errorMessage(caught)}`,
                );
            }
        },
        [
            invalidate,
            client,
            fullContentVisibleIds,
            setFullContentVisible,
            mutateRequest,
            updateArticleTranslationState,
            showToast,
        ],
    );

    const generateArticleSummary = useCallback(
        async (
            article: Article,
            promptId: string | null,
            regenerate: boolean,
        ) => {
            const isYouTubeVideo = article.media?.provider === "youtube";
            const feature = bootstrap?.aiSettings.features.articleSummary;
            const provider = feature
                ? bootstrap?.aiSettings.providers.find(
                      (option) => option.id === feature.provider,
                  )
                : null;
            const configured =
                isYouTubeVideo ||
                (!!bootstrap?.aiSettings.credentialStorageAvailable &&
                    !!feature &&
                    !!provider?.configured);
            updateArticleSummaryState(article, (state) =>
                startSummary(state, promptId, configured),
            );
            if (!configured) {
                return;
            }
            try {
                const summary = await client.fetchQuery({
                    queryKey: summaryQueryKey(article, promptId),
                    queryFn: () =>
                        mutateRequest(() =>
                            api.summarizeArticle(
                                article.id,
                                promptId,
                                regenerate,
                                isYouTubeVideo
                                    ? YOUTUBE_SUMMARY_PROVIDER
                                    : feature?.provider,
                            ),
                        ),
                    staleTime: regenerate ? 0 : Infinity,
                    retry: false,
                });
                updateArticleSummaryState(article, (state) =>
                    settleSummary(state, promptId, { summary }),
                );
            } catch (caught) {
                if (isCancelledError(caught)) {
                    return;
                }
                updateArticleSummaryState(article, (state) =>
                    settleSummary(state, promptId, {
                        error: errorMessage(caught),
                    }),
                );
            }
        },
        [
            bootstrap?.aiSettings,
            client,
            mutateRequest,
            updateArticleSummaryState,
        ],
    );

    const runArticleSummaryPrompt = useCallback(
        (article: Article, promptId: string | null) => {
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
                updateArticleSummaryState(article, () => ({
                    kind: "ready",
                    promptId,
                    summary,
                }));
                return;
            }
            void generateArticleSummary(article, promptId, false);
        },
        [summaryFor, client, generateArticleSummary, updateArticleSummaryState],
    );

    const toggleArticleSummary = useCallback(
        (article: Article) => {
            const state = summaryFor(article);
            if (
                state.kind !== "closed" &&
                state.kind !== "loading" &&
                state.promptId === null
            ) {
                updateArticleSummaryState(article, closeSummary);
                return;
            }
            runArticleSummaryPrompt(article, null);
        },
        [summaryFor, updateArticleSummaryState, runArticleSummaryPrompt],
    );

    const regenerateArticleSummary = useCallback(
        (article: Article) => {
            void generateArticleSummary(
                article,
                summaryFor(article).promptId,
                true,
            );
        },
        [summaryFor, generateArticleSummary],
    );

    const translateArticle = useCallback(
        async (article: Article) => {
            const state = translationFor(article);
            if (state.kind === "translating") {
                return;
            }
            if (state.kind === "translated") {
                updateArticleTranslationState(article, showOriginal);
                return;
            }
            const sourceKind = articleTranslationSourceKind(
                article,
                fullContentVisibleIds.has(article.id),
            );
            const { translation } = state;
            if (
                translation !== null &&
                translation.language ===
                    bootstrap?.settings.translationLanguage &&
                translation.sourceKind === sourceKind
            ) {
                updateArticleTranslationState(article, () => ({
                    kind: "translated",
                    translation,
                }));
                return;
            }
            updateArticleTranslationState(article, ({ translation }) => ({
                kind: "translating",
                translation,
            }));
            try {
                const translation = await client.fetchQuery({
                    queryKey: [
                        "enrichment",
                        "translation",
                        article.id,
                        article.contentRevision,
                        sourceKind,
                        bootstrap?.settings.translationLanguage,
                    ],
                    queryFn: () =>
                        mutateRequest(() =>
                            api.translateArticle(
                                article.id,
                                sourceKind,
                                bootstrap?.aiSettings.features.articleSummary
                                    ?.provider,
                            ),
                        ),
                    staleTime: Infinity,
                    retry: false,
                });
                // Changing the text or language cancels its pending query.
                const current =
                    sourceKind === translation.sourceKind &&
                    translation.language ===
                        bootstrap?.settings.translationLanguage;
                updateArticleTranslationState(article, (state) =>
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
                updateArticleTranslationState(article, (state) =>
                    settleTranslation(state, {
                        error: errorMessage(caught),
                        configurationMissing,
                    }),
                );
            }
        },
        [
            translationFor,
            fullContentVisibleIds,
            bootstrap?.aiSettings,
            bootstrap?.settings.translationLanguage,
            client,
            mutateRequest,
            updateArticleTranslationState,
        ],
    );

    const previousSettings = useRef(bootstrap?.settings);
    useEffect(() => {
        const previous = previousSettings.current;
        const settings = bootstrap?.settings;
        previousSettings.current = settings;
        if (!previous || !settings || previous === settings) {
            return;
        }
        if (
            settings.ordering !== previous.ordering ||
            settings.sortDirection !== previous.sortDirection ||
            settings.groupRelatedArticles !== previous.groupRelatedArticles
        ) {
            // Reopening a cached view would preserve its old reading sequence
            // and split newly grouped stories across unrelated articles.
            void client.resetQueries({
                queryKey: readerKeys.lists,
                type: "inactive",
            });
            void queue.loadArticles();
        }
        const { resetTranslationState, invalidatedSummaryPromptIds } =
            articleSettingsInvalidation(previous, settings);
        if (resetTranslationState) {
            invalidate("translation");
            setArticleTranslationStates(new Map());
        }
        if (invalidatedSummaryPromptIds.size) {
            for (const id of invalidatedSummaryPromptIds) {
                invalidate("summary", id);
            }
            setArticleSummaryStates(
                (states) =>
                    new Map(
                        [...states].filter(
                            ([, { state }]) =>
                                !invalidatedSummaryPromptIds.has(
                                    state.promptId,
                                ),
                        ),
                    ),
            );
            invalidateArticleSummaries(client, invalidatedSummaryPromptIds);
        }
    }, [
        bootstrap?.settings,
        invalidate,
        queue.loadArticles,
        client,
        setArticleSummaryStates,
        setArticleTranslationStates,
    ]);

    const applySettings = useCallback(
        (settings: AppSettings) => {
            dataResource.mutateBootstrap((current) => ({
                ...current,
                settings,
            }));
        },
        [dataResource],
    );

    const applyAiSettings = useCallback(
        (aiSettings: AiSettings) => {
            dataResource.mutateBootstrap((current) => ({
                ...current,
                aiSettings,
            }));
        },
        [dataResource],
    );

    return {
        fullContentVisible,
        summaryState: summaryFor(queue.activeArticle),
        translationState: translationFor(queue.activeArticle),
        toggleFullContent,
        toggleArticleSummary,
        runArticleSummaryPrompt,
        regenerateArticleSummary,
        toggleArticleTranslation: (article: Article) =>
            void translateArticle(article),
        applySettings,
        applyAiSettings,
    };
}

export type ArticleEnrichmentController = ReturnType<
    typeof useArticleEnrichment
>;
