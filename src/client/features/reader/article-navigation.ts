import { useCallback, useEffect, useRef, useState } from "react";
import { appRoutePath } from "../../../shared/app-routes";
import type { Article } from "../../../shared/types";
import { useReaderPreferences } from "../../session/provider";
import type { AppRouteController } from "../navigation/route";
import type { ArticleQueueController } from "./article-queue";
import { shouldAutoMarkRoutedArticleRead } from "./reader-state";

interface QueueFocus {
    path: string;
    articleId: number;
    index: number;
}

export function useArticleNavigation({
    queue,
    route,
    markOpenedArticleRead,
    markArticlesRead,
}: {
    queue: ArticleQueueController;
    route: AppRouteController;
    markOpenedArticleRead: (article: Article) => void;
    markArticlesRead: (
        articles: Article[],
        failureMessage: string,
    ) => Promise<boolean>;
}) {
    const filter = useReaderPreferences(
        (state) => state.articleFilters[queue.readingMode],
    );
    const openedArticleId = useRef<number | null>(null);
    const queueOrigin = useRef<QueueFocus | null>(null);
    const [keyboardFocus, setKeyboardFocus] = useState<
        | { kind: "article"; articleId: number }
        | ({ kind: "queue" } & QueueFocus)
        | null
    >(null);
    const clearKeyboardFocus = useCallback(() => setKeyboardFocus(null), []);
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

    function skipStory(currentId: number, from: number) {
        const story = queue.activeStory;
        if (
            !story ||
            story.end === from ||
            queue.activeArticle?.id !== currentId
        ) {
            return null;
        }
        const skipped = queue.articles
            .slice(from, story.end)
            .filter((article) => !article.isRead);
        void markArticlesRead(
            skipped,
            "Could not mark skipped articles as read",
        );
        return story.end;
    }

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
        const nextIndex =
            direction === "skip"
                ? skipStory(currentId, currentIndex + 1)
                : currentIndex + direction;
        if (nextIndex === null) {
            return false;
        }
        if (
            direction === "skip" &&
            nextIndex === queue.articles.length &&
            !queue.hasMore
        ) {
            returnToQueue(keyboard);
            return true;
        }
        const adjacent = queue.articles[nextIndex];
        if (adjacent) {
            openArticle(adjacent, keyboard);
            return true;
        }
        if (direction === -1 || !queue.canCheckForMore) {
            return false;
        }
        return openNextPage(currentRoute, keyboard);
    }

    async function openNextPage(
        currentRoute: ReturnType<typeof route.current>,
        keyboard: boolean,
    ) {
        const next = await queue.loadMoreArticles();
        if (route.current() !== currentRoute) {
            return false;
        }
        if (next) {
            openArticle(next, keyboard);
            return true;
        }
        if (queue.hasMore) {
            return false;
        }
        if (route.readerRoute.state === "all" && filter !== "all") {
            route.navigate(
                { ...route.readerRoute, state: "unread" },
                "replace",
            );
        } else {
            returnToQueue(keyboard);
        }
        return true;
    }

    return {
        openArticle,
        returnToQueue,
        keyboardFocus,
        clearKeyboardFocus,
        moveArticle,
    };
}
