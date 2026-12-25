import {
    isCancelledError,
    useIsMutating,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { telegramPostIdentity } from "../../../shared/telegram";
import type {
    AiSettings,
    AppSettings,
    Article,
    ArticleAiSummary,
    BootstrapData,
    ReadingMode,
} from "../../../shared/types";
import { xVideoPostIds } from "../../../shared/x";
import { ApiError, api, errorMessage } from "../../api/api";
import {
    articleQuery,
    counterMutationKey,
    readerKeys,
    telegramArticleMediaQuery,
    xArticleMediaQuery,
} from "../../api/query";
import { useRequestMutation } from "../../api/use-request-mutation";
import type { AppRouteController } from "../../app/route";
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
import type { ReaderData } from "./reader-data";
import {
    articleSettingsInvalidation,
    invalidateArticleSummaries,
} from "./reader-state";

interface ArticleEnrichmentOptions {
    bootstrap: BootstrapData | null;
    queue: ArticleQueueController;
    route: AppRouteController;
    dataResource: ReaderData;
    readingMode: ReadingMode;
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
    route,
    dataResource,
    readingMode,
    showToast,
}: ArticleEnrichmentOptions) {
    const client = useQueryClient();
    const changingCounters =
        useIsMutating({ mutationKey: counterMutationKey }) > 0;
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
    const [articleContentErrors, setArticleContentErrors] = useState<
        Map<number, string>
    >(() => new Map());
    const fullContentVisibleIdsRef = useRef(new Set<number>());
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
    const translationLanguageRef = useRef(
        bootstrap?.settings.translationLanguage,
    );
    const previousQueryRevision = useRef(queue.queryRevision);
    translationLanguageRef.current = bootstrap?.settings.translationLanguage;

    useEffect(() => {
        if (previousQueryRevision.current === queue.queryRevision) {
            return;
        }
        previousQueryRevision.current = queue.queryRevision;
        // The article can open before its surrounding queue arrives.
        const current = route.routedArticleId;
        const visible = new Set<number>();
        if (current !== null && fullContentVisibleIdsRef.current.has(current)) {
            visible.add(current);
        }
        fullContentVisibleIdsRef.current = visible;
        setArticleContentErrors(new Map());
        invalidate("translation");
        setFullContentVisibleIds(new Set(visible));
        setArticleTranslationStates(new Map());
    }, [
        invalidate,
        queue.queryRevision,
        route.routedArticleId,
        setArticleTranslationStates,
    ]);

    useEffect(
        () => () => {
            invalidate("summary");
            invalidate("translation");
        },
        [invalidate],
    );

    const loadFullArticle = useCallback(
        async (article: Article, retry = false) => {
            if (
                queue.fullContentLoadedIds.current.has(article.id) ||
                queue.openingArticleIds.current.has(article.id)
            ) {
                return;
            }
            if (!retry && articleContentErrors.has(article.id)) {
                return;
            }

            if (retry) {
                setArticleContentErrors((current) => {
                    if (!current.has(article.id)) {
                        return current;
                    }
                    const next = new Map(current);
                    next.delete(article.id);
                    return next;
                });
            }
            try {
                const fullArticle = await client.fetchQuery(
                    articleQuery(article.id),
                );
                const current = queue
                    .getArticles()
                    .find((item) => item.id === article.id);
                if (
                    !current ||
                    fullContentVisibleIdsRef.current.has(article.id) ||
                    queue.fullContentLoadedIds.current.has(article.id)
                ) {
                    return;
                }
                // A preload may have started before the user read or saved it.
                if (
                    current.isRead !== article.isRead ||
                    current.isSaved !== article.isSaved
                ) {
                    client.setQueryData(readerKeys.article(article.id), {
                        ...fullArticle,
                        isRead: current.isRead,
                        isSaved: current.isSaved,
                    });
                }
                const html = fullArticle.feedContentHtml;
                const currentRoute = route.current();
                const visible =
                    currentRoute.kind === "article" &&
                    currentRoute.articleId === article.id;
                if (!visible && html?.includes("<img")) {
                    // Only the lead image can be visible on opening a long post.
                    const template = document.createElement("template");
                    template.innerHTML = html;
                    const source =
                        template.content.querySelector<HTMLImageElement>(
                            "img:not([loading='lazy' i])",
                        );
                    if (source && !source.closest("picture")) {
                        const image = new Image();
                        image.fetchPriority = "low";
                        image.referrerPolicy = "no-referrer";
                        image.sizes = source.sizes;
                        image.srcset = source.srcset;
                        image.src = source.src;
                    }
                }
                // Media inserted after the text appears pushes it down, so
                // fetch its details with the text.
                for (const postId of xVideoPostIds(
                    fullArticle.url,
                    fullArticle.feedContentHtml,
                )) {
                    void client.prefetchQuery(
                        xArticleMediaQuery(fullArticle.id, postId),
                    );
                }
                if (telegramPostIdentity(fullArticle.url)) {
                    void client.prefetchQuery(
                        telegramArticleMediaQuery(fullArticle.id),
                    );
                }
                queue.mergeArticle(fullArticle);
            } catch (caught) {
                if (isCancelledError(caught)) {
                    return;
                }
                setArticleContentErrors((current) =>
                    new Map(current).set(article.id, errorMessage(caught)),
                );
            }
        },
        [articleContentErrors, client, queue, route.current],
    );

    useEffect(() => {
        if (readingMode === "expanded" || queue.loading) {
            return;
        }
        if (
            queue.activeArticle &&
            !queue.fullContentLoadedIds.current.has(queue.activeArticle.id)
        ) {
            void loadFullArticle(queue.activeArticle);
            const next = queue.articles[queue.activeArticleIndex + 1];
            if (next) {
                void loadFullArticle(next);
            }
            return;
        }
        // Keep the articles one step back and two steps ahead ready, so rapid
        // navigation never waits.
        const active = Math.max(0, queue.activeArticleIndex);
        for (const article of queue.articles.slice(
            Math.max(0, active - 1),
            queue.activeArticleIndex < 0 ? 1 : active + 3,
        )) {
            void loadFullArticle(article);
        }
    }, [loadFullArticle, queue, readingMode]);

    const mergeExtractedArticle = useCallback(
        (extracted: Article) => {
            queue.mergeArticle(extracted);
            if (extracted.extractionStatus !== "complete") {
                return;
            }
            updateArticleSummaryState(extracted, dropFeedTextSummary);
        },
        [queue.mergeArticle, updateArticleSummaryState],
    );

    const extractingArticle = queue.activeArticle;
    const extraction = useQuery({
        ...articleQuery(extractingArticle?.id ?? 0),
        enabled:
            !changingCounters &&
            extractingArticle !== null &&
            fullContentVisibleIds.has(extractingArticle.id) &&
            (extractingArticle.extractionStatus === "pending" ||
                extractingArticle.extractionStatus === "processing"),
        refetchInterval: 2_000,
    });
    useEffect(() => {
        if (extraction.data && fullContentVisibleIds.has(extraction.data.id)) {
            mergeExtractedArticle(extraction.data);
        }
    }, [extraction.data, fullContentVisibleIds, mergeExtractedArticle]);

    useEffect(() => {
        if (
            route.routedArticleId !== null &&
            queue.activeArticle?.id === route.routedArticleId
        ) {
            void loadFullArticle(queue.activeArticle);
        }
    }, [loadFullArticle, queue.activeArticle, route.routedArticleId]);

    const toggleFullContent = useCallback(
        async (article: Article) => {
            if (!article.url || article.media) {
                return;
            }
            const action = fullContentToggleAction(
                article,
                fullContentVisibleIdsRef.current.has(article.id),
            );
            if (action === "wait") {
                return;
            }
            invalidate("translation", article.id);
            updateArticleTranslationState(article, showOriginal);
            if (action === "hide") {
                fullContentVisibleIdsRef.current.delete(article.id);
                setFullContentVisibleIds((current) => {
                    const next = new Set(current);
                    next.delete(article.id);
                    return next;
                });
                return;
            }
            fullContentVisibleIdsRef.current.add(article.id);
            setFullContentVisibleIds((current) =>
                new Set(current).add(article.id),
            );
            if (action === "show") {
                return;
            }
            try {
                mergeExtractedArticle(
                    await mutateRequest(() => api.loadFullContent(article.id)),
                );
            } catch (caught) {
                fullContentVisibleIdsRef.current.delete(article.id);
                setFullContentVisibleIds((current) => {
                    const next = new Set(current);
                    next.delete(article.id);
                    return next;
                });
                showToast(
                    `Could not load the full article: ${errorMessage(caught)}`,
                );
                void loadFullArticle(article);
            }
        },
        [
            invalidate,
            loadFullArticle,
            mergeExtractedArticle,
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
                                isYouTubeVideo ? "gemini" : feature?.provider,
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

    const generateArticleTranslation = useCallback(
        async (article: Article) => {
            const sourceKind = articleTranslationSourceKind(
                article,
                fullContentVisibleIdsRef.current.has(article.id),
            );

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
                const currentArticle = queue
                    .getArticles()
                    .find((item) => item.id === article.id);
                const currentSourceKind = currentArticle
                    ? articleTranslationSourceKind(
                          currentArticle,
                          fullContentVisibleIdsRef.current.has(article.id),
                      )
                    : sourceKind;
                const current =
                    currentSourceKind === translation.sourceKind &&
                    translation.language === translationLanguageRef.current;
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
            bootstrap?.aiSettings,
            bootstrap?.settings.translationLanguage,
            client,
            mutateRequest,
            updateArticleTranslationState,
            queue.getArticles,
        ],
    );

    const toggleArticleTranslation = useCallback(
        (article: Article) => {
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
                fullContentVisibleIdsRef.current.has(article.id),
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
            void generateArticleTranslation(article);
        },
        [
            translationFor,
            bootstrap?.settings.translationLanguage,
            generateArticleTranslation,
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
            settings.sortDirection !== previous.sortDirection
        ) {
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
            queue.setArticles((current) =>
                invalidateArticleSummaries(
                    current,
                    invalidatedSummaryPromptIds,
                ),
            );
        }
    }, [
        bootstrap?.settings,
        invalidate,
        queue.loadArticles,
        queue.setArticles,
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
        articleContentErrors,
        loadFullArticle,
        retryArticleContent: (article: Article) =>
            void loadFullArticle(article, true),
        fullContentVisibleIds,
        summaryFor,
        translationFor,
        toggleFullContent,
        toggleArticleSummary,
        runArticleSummaryPrompt,
        regenerateArticleSummary,
        toggleArticleTranslation,
        applySettings,
        applyAiSettings,
    };
}

export type ArticleEnrichmentController = ReturnType<
    typeof useArticleEnrichment
>;
