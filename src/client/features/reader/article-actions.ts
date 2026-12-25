import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { appRoutePath } from "../../../shared/app-routes";
import type {
    Article,
    BootstrapData,
    MarkReadAgeDays,
} from "../../../shared/types";
import { api, errorMessage } from "../../api/api";
import { readerKeys } from "../../api/query";
import { useRequestMutation } from "../../api/use-request-mutation";
import type { AppRouteController } from "../../app/route";
import { useReaderPreferences } from "../../app/session-state";
import { copyText } from "../../platform/clipboard";
import type { ArticleEnrichmentController } from "./article-enrichment";
import type { ArticleQueueController } from "./article-queue";
import {
    type ArticleStateChange,
    updateReaderArticleStates,
} from "./article-state";
import type { ReaderData } from "./reader-data";
import {
    articleQueryForReaderRoute,
    shouldAutoMarkRoutedArticleRead,
} from "./reader-state";

interface ArticleActionsOptions {
    loadFullArticle: ArticleEnrichmentController["loadFullArticle"];
    queue: ArticleQueueController;
    route: AppRouteController;
    dataResource: ReaderData;
    showToast: (message: string) => void;
}

interface QueueFocus {
    path: string;
    articleId: number;
    index: number;
}

function articleQuantity(count: number) {
    return `${count} ${count === 1 ? "article" : "articles"}`;
}

function markedReadMessage(count: number, showCounts: boolean) {
    return showCounts
        ? `Marked ${articleQuantity(count)} as read`
        : "Articles marked as read";
}

export function useArticleActions({
    loadFullArticle,
    queue,
    route,
    dataResource,
    showToast,
}: ArticleActionsOptions) {
    const showCounts = useReaderPreferences((state) => state.showUnreadCounts);
    const filter = useReaderPreferences(
        (state) => state.articleFilters[queue.readingMode],
    );
    const client = useQueryClient();
    const { run: mutateRequest, isPending: markReadPending } =
        useRequestMutation();
    const pendingChanges = useRef(
        new Set<{ ids: number[]; change: ArticleStateChange }>(),
    );
    const openedArticleId = useRef<number | null>(null);
    const queueOrigin = useRef<QueueFocus | null>(null);
    const [keyboardFocus, setKeyboardFocus] = useState<
        | { kind: "article"; articleId: number }
        | ({ kind: "queue" } & QueueFocus)
        | null
    >(null);
    const clearKeyboardFocus = useCallback(() => setKeyboardFocus(null), []);
    const loadBootstrap = dataResource.loadBootstrap;
    const loadArticles = queue.loadArticles;

    const changeArticlesState = useCallback(
        async (
            candidates: Article[],
            change: ArticleStateChange,
            request: (ids: number[]) => Promise<{ updated: number } | Article>,
            failureMessage: string,
            keepDownload = false,
        ): Promise<boolean> => {
            const ids = [...new Set(candidates.map((article) => article.id))];
            const pending = { ids, change };
            pendingChanges.current.add(pending);
            try {
                const result = await dataResource.runCounterMutation(
                    candidates,
                    () => request(ids),
                    () =>
                        updateReaderArticleStates(
                            client,
                            new Map(ids.map((id) => [id, change])),
                        ),
                    keepDownload,
                );
                // Feed-backed articles already updated their counts locally.
                // Reconcile saved-only articles and partial changes with the server.
                if (
                    candidates.some((article) => article.feedId === null) ||
                    ("updated" in result && result.updated !== ids.length)
                ) {
                    void dataResource.loadBootstrap();
                }
                return true;
            } catch (caught) {
                showToast(`${failureMessage}: ${errorMessage(caught)}`);
                return false;
            } finally {
                pendingChanges.current.delete(pending);
            }
        },
        [client, dataResource, showToast],
    );
    const changeArticleState = useCallback(
        (article: Article, change: ArticleStateChange) =>
            changeArticlesState(
                [article],
                change,
                async () => {
                    const key = readerKeys.article(article.id);
                    const settings = () =>
                        client.getQueryData<BootstrapData>(readerKeys.bootstrap)
                            ?.settings;
                    const before = settings();
                    const updated = await api.updateArticleState(
                        article.id,
                        change,
                    );
                    // The read or saved change is already visible. Only reuse
                    // the body if no newer delivery or prompt edit superseded it.
                    if (
                        !client.getQueryState(key)?.isInvalidated &&
                        (!updated.aiSummary || settings() === before)
                    ) {
                        client.setQueryData(key, updated);
                    }
                    return updated;
                },
                "Could not update the article",
            ),
        [changeArticlesState, client],
    );

    const markOpenedArticleRead = useCallback(
        (article: Article) => {
            for (const { ids, change } of pendingChanges.current) {
                if (change.isRead !== undefined && ids.includes(article.id)) {
                    return;
                }
            }
            // The state response includes the complete article. For articles
            // already prepared, only ask the server for a count.
            const detail = client.getQueryState(readerKeys.article(article.id));
            if (
                queue.fullContentLoadedIds.current.has(article.id) ||
                detail?.data !== undefined ||
                detail?.fetchStatus === "fetching" ||
                pendingChanges.current.size > 0
            ) {
                void changeArticlesState(
                    [article],
                    { isRead: true },
                    (ids) => api.markRead({ articleIds: ids }),
                    "Could not update the article",
                    // loadFullArticle merges this download with the new state.
                    detail?.data === undefined,
                );
                void loadFullArticle(article, true);
            } else {
                queue.openingArticleIds.current.add(article.id);
                void changeArticleState(article, { isRead: true }).then(() => {
                    queue.openingArticleIds.current.delete(article.id);
                    // A failed read update must not prevent opening the article.
                    void loadFullArticle(article, true);
                });
            }
        },
        [
            changeArticleState,
            changeArticlesState,
            client,
            loadFullArticle,
            queue.fullContentLoadedIds,
            queue.openingArticleIds,
        ],
    );

    // A second shortcut can arrive before an earlier change reaches the
    // cache or before React renders the updated article.
    function toggleState(
        article: Article,
        field: keyof ArticleStateChange,
        notify: boolean,
    ) {
        const current =
            queue.getArticles().find((item) => item.id === article.id) ??
            article;
        let value = current[field];
        for (const { ids, change } of pendingChanges.current) {
            if (change[field] !== undefined && ids.includes(article.id)) {
                value = change[field];
            }
        }
        const next = !value;
        void changeArticleState(article, { [field]: next }).then((saved) => {
            if (saved && notify) {
                if (field === "isRead") {
                    showToast(
                        next
                            ? "Article marked as read"
                            : "Article marked as unread",
                    );
                } else {
                    showToast(next ? "Article saved" : "Removed from Saved");
                }
            }
        });
    }

    const openArticle = useCallback(
        (article: Article, keyboard = false) => {
            const current = route.current();
            const index = queue
                .getArticles()
                .findIndex((item) => item.id === article.id);
            if (current.kind === "reader") {
                queueOrigin.current = {
                    path: appRoutePath(current),
                    articleId: article.id,
                    index,
                };
                setKeyboardFocus(
                    keyboard
                        ? { kind: "article", articleId: article.id }
                        : null,
                );
            }
            openedArticleId.current = article.id;
            if (article.isRead) {
                void loadFullArticle(article, true);
            } else {
                markOpenedArticleRead(article);
            }
            route.navigate(
                { kind: "article", articleId: article.id },
                current.kind === "article" ? "replace" : "push",
                index,
            );
        },
        [markOpenedArticleRead, loadFullArticle, queue.getArticles, route],
    );

    useEffect(() => {
        if (
            route.route.kind !== "article" &&
            route.current().kind !== "article"
        ) {
            queueOrigin.current = null;
        }
    }, [route.route.kind, route.current]);

    function returnToQueue(keyboard: boolean) {
        const current = route.current();
        if (keyboard && current.kind === "article") {
            const path = appRoutePath(route.readerRoute);
            const origin = queueOrigin.current;
            setKeyboardFocus({
                kind: "queue",
                ...(origin?.path === path
                    ? origin
                    : {
                          path,
                          articleId: current.articleId,
                          index:
                              route.articleContext()?.articleIndex ??
                              queue.activeArticleIndex,
                      }),
            });
        } else {
            clearKeyboardFocus();
        }
        route.returnToArticleList();
    }

    // Returning from settings or the rule editor resumes the same article.
    // Only the list or a different article ends this visit.
    useEffect(() => {
        const article = queue.activeArticle;
        const current = route.current();
        if (current.kind === "reader") {
            openedArticleId.current = null;
        }
        if (current.kind !== "article" || article?.id !== current.articleId) {
            return;
        }
        const shouldRead = shouldAutoMarkRoutedArticleRead(
            article,
            openedArticleId.current,
        );
        openedArticleId.current = article.id;
        if (shouldRead) {
            markOpenedArticleRead(article);
        }
    }, [markOpenedArticleRead, queue.activeArticle, route]);

    const moveArticle = useCallback(
        async (direction: 1 | -1, keyboard = false): Promise<boolean> => {
            const currentRoute = route.current();
            if (currentRoute.kind !== "article") {
                const first = queue.articles[0];
                if (!first) {
                    return false;
                }
                openArticle(first, keyboard);
                return true;
            }
            const currentId = currentRoute.articleId;
            const currentIndex = queue.articles.findIndex(
                (article) => article.id === currentId,
            );
            if (currentIndex < 0) {
                return false;
            }
            const adjacent = queue.articles[currentIndex + direction];
            if (adjacent) {
                openArticle(adjacent);
                return true;
            }
            if (direction === -1) {
                return false;
            }
            if (queue.nextCursor) {
                const [next] = await queue.loadOlderArticles();
                if (!next || route.current() !== currentRoute) {
                    return false;
                }
                openArticle(next);
                return true;
            }
            if (queue.loading || queue.loadingMore || !queue.queueReady) {
                return false;
            }
            await queue.refreshQueue();
            if (route.current() !== currentRoute) {
                return false;
            }
            const articles = queue.getArticles();
            const next =
                articles[
                    articles.findIndex((article) => article.id === currentId) +
                        1
                ];
            if (next) {
                openArticle(next);
            } else {
                route.navigate(
                    filter === "all" && route.readerRoute.state === "all"
                        ? route.readerRoute
                        : { ...route.readerRoute, state: "unread" },
                    "replace",
                );
            }
            return true;
        },
        [filter, openArticle, queue, route],
    );

    const copyArticleUrl = useCallback(
        async (article: Article | null) => {
            if (!article?.url) {
                showToast("This article has no source link.");
                return;
            }
            try {
                await copyText(article.url);
                showToast("Article link copied");
            } catch {
                showToast(
                    "Could not copy the article link. Copy it from the source page instead.",
                );
            }
        },
        [showToast],
    );

    const openArticleSource = useCallback(
        (article: Article | null) => {
            if (!article?.url) {
                showToast("This article has no source link.");
                return;
            }
            window.open(article.url, "_blank", "noopener,noreferrer");
        },
        [showToast],
    );

    const markArticleBatchRead = useCallback(
        async (candidates: Article[]): Promise<boolean> => {
            const unique = new Map<number, Article>();
            for (const article of candidates) {
                if (!article.isRead) {
                    unique.set(article.id, article);
                }
            }
            const unreadArticles = [...unique.values()];
            if (unreadArticles.length === 0) {
                return true;
            }

            return changeArticlesState(
                unreadArticles,
                { isRead: true },
                (ids) => api.markRead({ articleIds: ids }),
                "Could not mark articles as read",
            );
        },
        [changeArticlesState],
    );

    const markVisibleRead = useCallback(async () => {
        const unreadArticles = queue.articles.filter(
            (article) => !article.isRead,
        );
        if (unreadArticles.length === 0) {
            showToast("This view has no unread articles.");
            return;
        }
        if (await markArticleBatchRead(unreadArticles)) {
            showToast(markedReadMessage(unreadArticles.length, showCounts));
        }
    }, [markArticleBatchRead, queue.articles, showCounts, showToast]);

    const markOlderArticlesRead = useCallback(
        async (days: MarkReadAgeDays) => {
            try {
                const filters = articleQueryForReaderRoute(route.readerRoute);
                await mutateRequest(async () => {
                    const noMatchesMessage = "No matching unread articles";
                    const { count, olderThan } = await api.previewMarkRead({
                        ...filters,
                        olderThanDays: days,
                    });
                    if (count === 0) {
                        showToast(noMatchesMessage);
                        return;
                    }
                    if (
                        !window.confirm(
                            showCounts
                                ? `Mark ${articleQuantity(count)} as read?`
                                : `Mark all articles older than ${days === 1 ? "a day" : `${days} days`} in this view as read?`,
                        )
                    ) {
                        return;
                    }
                    const { updated } = await api.markRead({
                        ...filters,
                        olderThan,
                        confirmedCount: count,
                    });
                    await Promise.all([loadBootstrap(), loadArticles()]);
                    showToast(
                        updated === 0
                            ? noMatchesMessage
                            : markedReadMessage(updated, showCounts),
                    );
                });
            } catch (caught) {
                showToast(
                    `Could not mark older articles as read: ${errorMessage(caught)}`,
                );
            }
        },
        [
            loadArticles,
            loadBootstrap,
            route.readerRoute,
            showCounts,
            showToast,
            mutateRequest,
        ],
    );

    return {
        markReadPending,
        toggleRead: (article: Article, notify = false) =>
            toggleState(article, "isRead", notify),
        toggleSave: (article: Article, notify = false) =>
            toggleState(article, "isSaved", notify),
        openArticle,
        returnToQueue,
        keyboardFocus,
        clearKeyboardFocus,
        moveArticle,
        copyArticleUrl,
        openArticleSource,
        markPassedArticlesRead: markArticleBatchRead,
        markVisibleRead,
        markOlderArticlesRead,
    };
}
