import { type RefObject, useEffect, useLayoutEffect } from "react";
import {
    ALL_FEEDS,
    appRoutePath,
    DEFAULT_READER_ROUTE,
    feedScope,
} from "../../../shared/app-routes";
import type { Article, BootstrapData, Rule } from "../../../shared/types";
import { useReaderPreferences } from "../../session/provider";
import type { AnimationOrigin } from "../../ui/motion";
import { useRefreshFeeds } from "../feeds/refresh";
import { ContentFilters, useContentFilters } from "./article/content-rules";
import type { useArticleActions } from "./article-actions";
import type { ArticleEnrichmentController } from "./article-enrichment";
import type { ArticleQueueController } from "./article-queue";
import type { ReaderNavigation } from "./navigation";
import { availableReaderRoute, readerHeading } from "./reader-state";
import { EmptyArticles, InlineError, ReaderSkeleton } from "./reader-states";
import { ReaderToolbar } from "./reader-toolbar";
import { ArticleList } from "./views/article-list";
import { ReaderPane } from "./views/reader-pane";
import "./reader.css";

interface ReaderWorkspaceProps {
    bootstrap: BootstrapData;
    rules: Rule[] | null;
    queue: ArticleQueueController;
    articleActions: ReturnType<typeof useArticleActions>;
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
    const refresh = useRefreshFeeds();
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
    const { selectScope, changeReadingMode } = route;
    const readerOpen = route.routedArticleId !== null;
    const displayedReaderRoute =
        !readerOpen && !queue.showLoading && !queue.error
            ? (queue.loadedReaderRoute ?? route.readerRoute)
            : route.readerRoute;
    const displayedFeedId =
        displayedReaderRoute.scope === "feed"
            ? displayedReaderRoute.scopeId
            : null;
    const { title, unreadCount } = readerHeading(
        bootstrap,
        displayedReaderRoute,
    );

    function filterSelectedText(
        article: Article,
        text: string,
        origin: AnimationOrigin,
    ) {
        const pattern = text.replace(/\s+/g, " ").trim();
        if (pattern) {
            route.openRulesFromArticle({
                article,
                origin,
                pattern,
                articleIndex: Math.max(
                    0,
                    queue.articles.findIndex((item) => item.id === article.id),
                ),
                returnRoute: route.readerRoute,
            });
        }
    }

    function clearSearch() {
        route.setSearchInput("");
        route.navigate({ ...route.readerRoute, search: "" });
    }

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
                title={title}
                articleState={displayedReaderRoute.state}
                hiddenFilter={
                    displayedReaderRoute.state === "hidden" && !readerOpen
                        ? {
                              feeds: bootstrap.feeds,
                              feedId: displayedFeedId,
                              onFeedChange: (feedId) =>
                                  selectScope(feedScope(feedId), "hidden"),
                              onBack: () =>
                                  route.navigate({ kind: "rules" }, "replace"),
                          }
                        : null
                }
                unreadCount={unreadCount}
                searchInput={route.searchInput}
                searchActive={Boolean(route.readerRoute.search)}
                mode={displayedMode}
                refreshing={bootstrap.feeds.some((feed) => feed.refreshing)}
                markReadPending={
                    articleActions.markReadPending || queue.loading
                }
                readingArticle={readerOpen}
                manualRefreshEnabled={bootstrap.capabilities.manualRefresh}
                onArticleStateChange={(state) => {
                    setArticleFilter(state);
                    selectScope(displayedReaderRoute, state);
                }}
                onSearchInput={route.setSearchInput}
                onSearch={(event) => {
                    event.preventDefault();
                    route.navigate({
                        ...route.readerRoute,
                        search: route.searchInput.trim(),
                    });
                }}
                onClearSearch={clearSearch}
                onModeChange={changeReadingMode}
                onRefresh={() => void refresh(route.readerRoute)}
                onRefreshAll={() => void refresh(ALL_FEEDS)}
                onMarkRead={() => void articleActions.markVisibleRead()}
                onMarkReadByAge={(days) =>
                    void articleActions.markOlderArticlesRead(days)
                }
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
                        onClearSearch={clearSearch}
                    />
                ) : (
                    <>
                        {(!readerOpen || displayedMode === "grouped") && (
                            <ArticleList
                                feeds={bootstrap.feeds}
                                singleFeed={displayedFeedId !== null}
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
                                view={{
                                    article: queue.activeArticle,
                                    story: queue.activeStory,
                                    contentLoaded: queue.contentLoaded,
                                    contentError: queue.contentError,
                                    fullContentVisible:
                                        articleEnrichment.fullContentVisible,
                                    summaryState:
                                        articleEnrichment.summaryState,
                                    translationState:
                                        articleEnrichment.translationState,
                                }}
                                previousArticle={
                                    queue.articles[queue.activeArticleIndex - 1]
                                }
                                nextArticle={
                                    queue.articles[queue.activeArticleIndex + 1]
                                }
                                focusHeading={
                                    !route.pending &&
                                    keyboardFocus?.kind === "article" &&
                                    keyboardFocus.articleId ===
                                        route.routedArticleId
                                        ? keyboardFocus.articleId
                                        : undefined
                                }
                                onFocusHeading={clearKeyboardFocus}
                                onRetryContent={queue.retryRoutedArticle}
                                canPrevious={queue.activeArticleIndex > 0}
                                canNext={
                                    queue.queueReady &&
                                    !queue.loading &&
                                    !queue.loadingMore
                                }
                                translationLanguage={
                                    bootstrap.settings.translationLanguage
                                }
                                customPrompts={bootstrap.settings.customPrompts}
                                showYouTubeDescriptions={
                                    bootstrap.settings.showYouTubeDescriptions
                                }
                                onBack={articleActions.returnToQueue}
                                singleKeyShortcuts={
                                    bootstrap.settings.singleKeyShortcuts
                                }
                                onOpen={articleActions.openArticle}
                                hasNext={
                                    queue.activeArticleIndex + 1 <
                                        queue.articles.length ||
                                    !!queue.nextCursor
                                }
                                onAdvance={articleActions.moveArticle}
                                onPrevious={() =>
                                    articleActions.moveArticle(-1)
                                }
                                onNext={() => articleActions.moveArticle(1)}
                                onToggleRead={articleActions.toggleRead}
                                onToggleSave={articleActions.toggleSave}
                                onCopy={(article) =>
                                    void articleActions.copyArticleUrl(article)
                                }
                                onOpenSource={articleActions.openArticleSource}
                                onToggleFullContent={(article) =>
                                    void articleEnrichment.toggleFullContent(
                                        article,
                                    )
                                }
                                onRunSummaryPrompt={
                                    articleEnrichment.runArticleSummaryPrompt
                                }
                                onToggleTranslation={
                                    articleEnrichment.toggleArticleTranslation
                                }
                                onRegenerateSummary={
                                    articleEnrichment.regenerateArticleSummary
                                }
                                onOpenAiSettings={() =>
                                    route.navigate({
                                        kind: "settings",
                                        category: "ai",
                                    })
                                }
                                onFilterSelection={filterSelectedText}
                            />
                        )}
                    </>
                )}
            </div>
        </ContentFilters>
    );
}
