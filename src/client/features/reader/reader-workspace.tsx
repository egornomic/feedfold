import { type RefObject, useEffect, useLayoutEffect } from "react";
import {
    ALL_FEEDS,
    appRoutePath,
    DEFAULT_READER_ROUTE,
    feedScope,
} from "../../../shared/app-routes";
import type { BootstrapData, Rule } from "../../../shared/types";
import { useReaderPreferences } from "../../session/provider";
import { ContentFilters, useContentFilters } from "./article/content-rules";
import type { ArticleActions } from "./article-actions";
import type { ArticleEnrichmentController } from "./article-enrichment";
import type { ArticleQueueController } from "./article-queue";
import type { ReaderNavigation } from "./navigation";
import { availableReaderRoute } from "./reader-state";
import { EmptyArticles, InlineError, ReaderSkeleton } from "./reader-states";
import { ReaderToolbar } from "./reader-toolbar";
import { ArticleList } from "./views/article-list";
import { ReaderPane } from "./views/reader-pane";
import "./reader.css";

interface ReaderWorkspaceProps {
    bootstrap: BootstrapData;
    rules: Rule[] | null;
    queue: ArticleQueueController;
    articleActions: ArticleActions;
    articleEnrichment: ArticleEnrichmentController;
    route: ReaderNavigation;
    readingWorkspaceRef: RefObject<HTMLDivElement | null>;
}

export function ReaderWorkspace({
    bootstrap,
    rules,
    queue,
    articleActions,
    articleEnrichment,
    route,
    readingWorkspaceRef,
}: ReaderWorkspaceProps) {
    const filters = useContentFilters(rules, bootstrap.folders);
    // A Latin preview can hide a Cyrillic post. Prepare both faces before navigation.
    useEffect(() => {
        for (const style of ["normal", "italic"]) {
            void document.fonts?.load(
                `${style} 1em "IBM Plex Sans Variable"`,
                "Ж",
            );
        }
    }, []);
    const readingMode = useReaderPreferences((state) => state.readingMode);
    const setArticleFilter = useReaderPreferences(
        (state) => state.setArticleFilter,
    );
    const displayedMode = queue.showLoading ? readingMode : queue.readingMode;
    const { selectScope } = route;
    const readerOpen = route.routedArticleId !== null;
    const displayedReaderRoute =
        !readerOpen && !queue.showLoading && !queue.error
            ? (queue.loadedReaderRoute ?? route.readerRoute)
            : route.readerRoute;
    useLayoutEffect(() => {
        const current = route.route;
        if (current.kind !== "reader" || route.pending) {
            return;
        }
        const next = availableReaderRoute(current, bootstrap);
        if (next !== current) {
            route.navigate(next, "replace");
        }
    }, [bootstrap, route.navigate, route.pending, route.route]);

    const readerPath = appRoutePath(displayedReaderRoute);
    const openFeed = (id: number) =>
        selectScope(feedScope(id), displayedReaderRoute.state);
    const { keyboardFocus, clearKeyboardFocus } = articleActions;
    const returningToQueue =
        keyboardFocus?.kind === "queue" &&
        route.route.kind === "reader" &&
        appRoutePath(route.route) === keyboardFocus.path
            ? keyboardFocus
            : null;
    const waitingForQueue =
        returningToQueue && (route.pending || queue.loading);
    const returnArticle =
        returningToQueue && !waitingForQueue
            ? (queue.articles.find(
                  (article) => article.id === returningToQueue.articleId,
              ) ??
              queue.articles[
                  Math.max(
                      0,
                      Math.min(
                          returningToQueue.index,
                          queue.articles.length - 1,
                      ),
                  )
              ])
            : undefined;
    useLayoutEffect(() => {
        if (
            returningToQueue &&
            !waitingForQueue &&
            (!returnArticle || queue.error)
        ) {
            readingWorkspaceRef.current?.querySelector("button")?.focus();
            clearKeyboardFocus();
        }
    }, [
        clearKeyboardFocus,
        queue.error,
        readingWorkspaceRef,
        returnArticle,
        returningToQueue,
        waitingForQueue,
    ]);

    return (
        <ContentFilters value={filters}>
            <ReaderToolbar
                bootstrap={bootstrap}
                navigation={route}
                displayed={displayedReaderRoute}
                mode={displayedMode}
                markRead={{
                    disabled: queue.loading || articleActions.markReadPending,
                    loaded: () => void articleActions.markVisibleRead(),
                    older: articleActions.markOlderArticlesRead,
                }}
            />

            <div
                ref={readingWorkspaceRef}
                className={
                    `reading-workspace mode-${displayedMode}` +
                    `${readerOpen ? " is-reading-article" : ""}`
                }
                data-scope={displayedReaderRoute.scope}
                aria-busy={queue.loading}
                inert={queue.loading && !queue.showLoading}
            >
                {queue.showLoading ? (
                    <ReaderSkeleton
                        mode={readerOpen ? "article" : displayedMode}
                    />
                ) : waitingForQueue ||
                  (queue.loading &&
                      !queue.loadedReaderRoute) ? null : queue.error ? (
                    <InlineError
                        title={
                            route.routedArticleId === null
                                ? "Could not load articles"
                                : "Could not load the article"
                        }
                        detail={queue.error}
                        retry={() =>
                            route.routedArticleId === null
                                ? void queue.loadArticles()
                                : queue.retryRoutedArticle()
                        }
                    />
                ) : queue.articles.length === 0 ? (
                    <EmptyArticles
                        hasFeeds={bootstrap.feeds.length > 0}
                        scope={displayedReaderRoute.scope}
                        search={displayedReaderRoute.search}
                        state={displayedReaderRoute.state}
                        onAddFeed={() => route.addSubscription()}
                        onShowSaved={() => selectScope(ALL_FEEDS, "saved")}
                        onShowAll={() => {
                            setArticleFilter("all");
                            route.navigate(
                                displayedReaderRoute.state === "all"
                                    ? { ...DEFAULT_READER_ROUTE, state: "all" }
                                    : { ...displayedReaderRoute, state: "all" },
                            );
                        }}
                        onManageFeeds={() => route.navigate({ kind: "feeds" })}
                        onClearSearch={() => route.searchArticles("")}
                    />
                ) : (
                    <>
                        {(!readerOpen || displayedMode === "grouped") && (
                            <ArticleList
                                feeds={bootstrap.feeds}
                                singleFeed={
                                    displayedReaderRoute.scope === "feed"
                                }
                                key={readerPath}
                                onOpenFeed={
                                    queue.readingMode === "grouped"
                                        ? openFeed
                                        : undefined
                                }
                                enabled={!queue.loading && !readerOpen}
                                loadMoreError={queue.loadMoreError}
                                articles={queue.articles}
                                stories={queue.stories}
                                onMarkStoryRead={articleActions.markVisibleRead}
                                focusArticleId={returnArticle?.id}
                                onFocusArticle={clearKeyboardFocus}
                                markReadOnScroll={
                                    bootstrap.settings.markReadOnScroll
                                }
                                showYouTubeDescriptions={
                                    bootstrap.settings.showYouTubeDescriptions
                                }
                                hasMore={
                                    queue.nextCursor !== null &&
                                    queue.readingMode === readingMode
                                }
                                loadingMore={queue.loadingMore}
                                onLoadMore={() => void queue.loadMoreArticles()}
                                onOpen={articleActions.openArticle}
                                onMarkPassedRead={
                                    articleActions.markPassedArticlesRead
                                }
                                onToggleRead={articleActions.toggleRead}
                                onToggleSave={articleActions.toggleSave}
                            />
                        )}
                        {queue.activeArticle && (
                            <ReaderPane
                                article={queue.activeArticle}
                                queue={queue}
                                actions={articleActions}
                                enrichment={articleEnrichment}
                                settings={bootstrap.settings}
                                route={route}
                            />
                        )}
                    </>
                )}
            </div>
        </ContentFilters>
    );
}
