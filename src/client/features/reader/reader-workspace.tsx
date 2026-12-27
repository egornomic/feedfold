import {
    type FormEvent,
    type RefObject,
    useEffect,
    useLayoutEffect,
} from "react";
import { appRoutePath, type ReaderRoute } from "../../../shared/app-routes";
import type {
    Article,
    BootstrapData,
    ReadingMode,
    Rule,
} from "../../../shared/types";
import type { AppRouteController, SelectScope } from "../../app/route";
import { useReaderPreferences } from "../../app/session-state";
import type { AnimationOrigin } from "../../ui/motion";
import type { FeedActionHandler } from "../feeds/feed-management";
import { ContentFilters, useContentFilters } from "./article/content-rules";
import type { useArticleActions } from "./article-actions";
import type { ArticleEnrichmentController } from "./article-enrichment";
import type { ArticleQueueController } from "./article-queue";
import {
    readerRouteForSelection,
    readerScopeLabel,
    readerScopeUnreadCount,
} from "./reader-state";
import { EmptyArticles, InlineError, ReaderSkeleton } from "./reader-states";
import { ReaderToolbar } from "./reader-toolbar";
import { ArticleList } from "./views/article-list";
import { ReaderPane } from "./views/reader-pane";

interface ReaderWorkspaceProps {
    bootstrap: BootstrapData;
    rules: Rule[] | null;
    queue: ArticleQueueController;
    articleActions: ReturnType<typeof useArticleActions>;
    articleEnrichment: ArticleEnrichmentController;
    route: AppRouteController;
    displayedReaderRoute: ReaderRoute;
    readerOpen: boolean;
    readingWorkspaceRef: RefObject<HTMLDivElement | null>;
    selectScope: SelectScope;
    submitSearch: (event: FormEvent) => void;
    changeReadingMode: (mode: ReadingMode) => void;
    refresh: (feedId?: number, forceAll?: boolean) => Promise<void>;
    openAddFeed: () => void;
    openFeedManagementById: FeedActionHandler<number>;
    filterSelectedText: (
        article: Article,
        text: string,
        origin: AnimationOrigin,
    ) => void;
}

export function ReaderWorkspace({
    bootstrap,
    rules,
    queue,
    articleActions,
    articleEnrichment,
    route,
    displayedReaderRoute,
    readerOpen,
    readingWorkspaceRef,
    selectScope,
    submitSearch,
    changeReadingMode,
    refresh,
    openAddFeed,
    openFeedManagementById,
    filterSelectedText,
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
    const selectedFeedId =
        route.readerRoute.scope === "feed" ? route.readerRoute.scopeId : null;
    const selectedFolderId =
        route.readerRoute.scope === "folder" ? route.readerRoute.scopeId : null;
    const displayedFeedId =
        displayedReaderRoute.scope === "feed"
            ? displayedReaderRoute.scopeId
            : null;
    const displayedFolderId =
        displayedReaderRoute.scope === "folder"
            ? displayedReaderRoute.scopeId
            : null;
    const title = readerScopeLabel(
        bootstrap,
        displayedFeedId,
        displayedFolderId,
        displayedReaderRoute.state,
    );

    // A bookmarked filter can outlive its subscription.
    useLayoutEffect(() => {
        const current = route.route;
        if (
            current.kind === "reader" &&
            current.state === "hidden" &&
            current.scope === "feed" &&
            !bootstrap.feeds.some((feed) => feed.id === current.scopeId)
        ) {
            route.navigate(
                { ...current, scope: "all", scopeId: null },
                "replace",
            );
        }
    }, [bootstrap.feeds, route.navigate, route.route]);

    const readerPath = appRoutePath(displayedReaderRoute);
    const openFeed = (id: number) =>
        selectScope(id, null, displayedReaderRoute.state);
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
                                  selectScope(feedId, null, "hidden"),
                              onBack: () =>
                                  route.navigate({ kind: "rules" }, "replace"),
                          }
                        : null
                }
                unreadCount={readerScopeUnreadCount(
                    bootstrap,
                    displayedFeedId,
                    displayedFolderId,
                )}
                searchInput={route.searchInput}
                searchActive={Boolean(route.readerRoute.search)}
                mode={displayedMode}
                refreshing={bootstrap.feeds.some((feed) => feed.refreshing)}
                markReadPending={
                    articleActions.markReadPending || queue.loading
                }
                hasCollapsedUnread={!!queue.collapsed}
                readingArticle={readerOpen}
                manualRefreshEnabled={bootstrap.capabilities.manualRefresh}
                onArticleStateChange={(state) => {
                    setArticleFilter(state);
                    selectScope(displayedFeedId, displayedFolderId, state);
                }}
                onSearchInput={route.setSearchInput}
                onSearch={submitSearch}
                onClearSearch={() => {
                    route.setSearchInput("");
                    route.navigate(
                        readerRouteForSelection(
                            route.readerRoute.state,
                            selectedFeedId,
                            selectedFolderId,
                            "",
                        ),
                    );
                }}
                onModeChange={changeReadingMode}
                onRefresh={() => void refresh()}
                onRefreshAll={() => void refresh(undefined, true)}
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
                        onAddFeed={openAddFeed}
                        onShowSaved={() => selectScope(null, null, "saved")}
                        onShowAll={() => {
                            setArticleFilter("all");
                            route.navigate(
                                displayedReaderRoute.state === "all"
                                    ? readerRouteForSelection(
                                          "all",
                                          null,
                                          null,
                                          "",
                                      )
                                    : { ...displayedReaderRoute, state: "all" },
                            );
                        }}
                        onManageFeeds={() => route.navigate({ kind: "feeds" })}
                        onClearSearch={() => {
                            route.navigate(
                                readerRouteForSelection(
                                    route.readerRoute.state,
                                    selectedFeedId,
                                    selectedFolderId,
                                    "",
                                ),
                            );
                        }}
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
                                compactRuns={
                                    displayedMode === "magazine" &&
                                    displayedReaderRoute.scope === "all" &&
                                    displayedReaderRoute.state === "unread" &&
                                    !displayedReaderRoute.search &&
                                    bootstrap.settings.ordering === "balanced"
                                }
                                stories={queue.stories}
                                collapsed={queue.collapsed}
                                onToggleStory={queue.toggleStory}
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
                                onFeedAction={openFeedManagementById}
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
