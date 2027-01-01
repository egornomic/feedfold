import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { appRoutePath } from "../../../shared/app-routes";
import {
    MARK_READ_BATCH_SIZE,
    type MarkReadAgeDays,
} from "../../../shared/reading-options";
import type { Article, BootstrapData } from "../../../shared/types";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { useRequestMutation } from "../../api/use-request-mutation";
import {
    type ArticleStateChange,
    articleQuery,
    articleStates,
    pendingArticleEdits,
    readerKeys,
} from "../../library/queries";
import type { LibraryData } from "../../library/use-library";
import { copyText } from "../../platform/clipboard";
import { useReaderPreferences } from "../../session/provider";
import type { AppRouteController } from "../navigation/route";
import type { ArticleQueueController } from "./article-queue";
import {
    articleFiltersForReaderRoute,
    shouldAutoMarkRoutedArticleRead,
} from "./reader-state";

interface ArticleActionsOptions {
    queue: ArticleQueueController;
    route: AppRouteController;
    dataResource: LibraryData;
    showToast: (message: string) => void;
}

interface QueueFocus {
    path: string;
    articleId: number;
    index: number;
}

function articleUpdateFailure(change: ArticleStateChange) {
    if (change.isSaved !== undefined) {
        return change.isSaved
            ? "Could not save the article"
            : "Could not remove the article from Saved";
    }
    return change.isRead
        ? "Could not mark the article as read"
        : "Could not mark the article as unread";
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
            failureMessage = articleUpdateFailure(change),
        ): Promise<boolean> => {
            try {
                const result = await dataResource.runCounterMutation(
                    candidates,
                    request,
                    change,
                );
                // Feed-backed articles already updated their counts locally.
                // Reconcile saved-only articles and partial changes with the server.
                if (
                    candidates.some((article) => article.feedId === null) ||
                    ("updated" in result &&
                        result.updated !== candidates.length)
                ) {
                    void dataResource.loadBootstrap();
                }
                return true;
            } catch (caught) {
                showToast(`${failureMessage}. ${errorMessage(caught)}`);
                return false;
            }
        },
        [dataResource, showToast],
    );
    const changeArticleState = useCallback(
        (article: Article, change: ArticleStateChange) =>
            changeArticlesState([article], change, async () => {
                const key = readerKeys.article(article.id);
                const settings = () =>
                    client.getQueryData<BootstrapData>(readerKeys.bootstrap)
                        ?.settings;
                const before = settings();
                const updated = await api.updateArticleState(
                    article.id,
                    change,
                );
                // The first read can supply a missing body. Later state
                // replies must never replace a newer extraction or summary.
                const cached = client.getQueryState(key);
                if (
                    !cached?.data &&
                    !cached?.isInvalidated &&
                    (!updated.aiSummary || settings() === before)
                ) {
                    client.setQueryData(key, updated);
                }
                return updated;
            }),
        [changeArticlesState, client],
    );

    // Both scrolling and the toolbar select unread rows from the same queue.
    // Keep that selection fixed and let each batch roll back independently.
    const markArticlesRead = useCallback(
        async (
            articles: Article[],
            failureMessage = "Could not mark articles as read",
        ) => {
            for (let i = 0; i < articles.length; i += MARK_READ_BATCH_SIZE) {
                const marked = await changeArticlesState(
                    articles.slice(i, i + MARK_READ_BATCH_SIZE),
                    { isRead: true },
                    (articleIds) => api.markRead({ articleIds }),
                    failureMessage,
                );
                if (!marked) {
                    return false;
                }
            }
            return true;
        },
        [changeArticlesState],
    );

    const markOpenedArticleRead = useCallback(
        (article: Article) => {
            const pending = pendingArticleEdits(client);
            if (pending.get(article.id)?.isRead !== undefined) {
                return;
            }
            // The state response includes the complete article. For articles
            // already prepared, only ask the server for a count.
            const detail = client.getQueryState(readerKeys.article(article.id));
            if (
                detail?.data !== undefined ||
                detail?.fetchStatus === "fetching" ||
                pending.size > 0
            ) {
                void changeArticlesState(
                    [article],
                    { isRead: true },
                    (articleIds) => api.markRead({ articleIds, opened: true }),
                );
                // A queued write must not hold up the next story.
                if (pending.size && !detail?.data) {
                    void client.prefetchQuery(articleQuery(article.id));
                }
            } else {
                void changeArticleState(article, { isRead: true });
            }
        },
        [changeArticleState, changeArticlesState, client],
    );

    // A second shortcut can arrive before an earlier change reaches the
    // cache or before React renders the updated article.
    function toggleState(
        article: Article,
        field: keyof ArticleStateChange,
        notify: boolean,
    ) {
        const pending = pendingArticleEdits(client).get(article.id);
        const next = !(
            pending?.[field] ?? articleStates(client).current(article)[field]
        );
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
            }
            setKeyboardFocus(
                keyboard ? { kind: "article", articleId: article.id } : null,
            );
            openedArticleId.current = article.id;
            if (!article.isRead) {
                markOpenedArticleRead(article);
            }
            route.navigate(
                { kind: "article", articleId: article.id },
                current.kind === "article" ? "replace" : "push",
                index,
            );
        },
        [markOpenedArticleRead, queue.getArticles, route],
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

    async function moveArticle(
        direction: 1 | -1 | "skip",
        keyboard = false,
    ): Promise<boolean> {
        const currentRoute = route.current();
        if (currentRoute.kind !== "article") {
            const first = queue.articles[0];
            if (!first || direction === "skip") {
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
        let nextIndex = currentIndex + (direction === -1 ? -1 : 1);
        if (direction === "skip") {
            const story = queue.activeStory;
            if (
                !story ||
                story.end === nextIndex ||
                queue.activeArticle?.id !== currentId
            ) {
                return false;
            }
            const skipped = queue.articles
                .slice(nextIndex, story.end)
                .filter((article) => !article.isRead);
            nextIndex = story.end;
            void markArticlesRead(
                skipped,
                "Could not mark skipped articles as read",
            );
            if (nextIndex === queue.articles.length && !queue.nextCursor) {
                returnToQueue(keyboard);
                return true;
            }
        }
        const adjacent = queue.articles[nextIndex];
        if (adjacent) {
            openArticle(adjacent, keyboard);
            return true;
        }
        if (direction === -1) {
            return false;
        }
        if (
            !queue.nextCursor &&
            (queue.loading || queue.loadingMore || !queue.queueReady)
        ) {
            return false;
        }
        const next = await queue.loadMoreArticles();
        if (route.current() !== currentRoute) {
            return false;
        }
        if (next) {
            openArticle(next, keyboard);
        } else if (queue.nextCursor) {
            return false;
        } else {
            route.navigate(
                filter === "all" && route.readerRoute.state === "all"
                    ? route.readerRoute
                    : { ...route.readerRoute, state: "unread" },
                "replace",
            );
        }
        return true;
    }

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

    const markVisibleRead = useCallback(
        async (articles = queue.articles) => {
            const unreadArticles = articles.filter(
                (article) => !article.isRead,
            );
            if (unreadArticles.length === 0) {
                showToast("This view has no unread articles.");
                return;
            }
            if (await markArticlesRead(unreadArticles)) {
                showToast(markedReadMessage(unreadArticles.length, showCounts));
            }
        },
        [markArticlesRead, queue.articles, showCounts, showToast],
    );

    const markOlderArticlesRead = useCallback(
        async (days: MarkReadAgeDays) => {
            try {
                const filters = articleFiltersForReaderRoute(route.readerRoute);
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
        markPassedArticlesRead: markArticlesRead,
        markVisibleRead,
        markOlderArticlesRead,
    };
}
