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
import {
    EMPTY_ARTICLE_SUMMARY_STATE,
    EMPTY_ARTICLE_TRANSLATION_STATE,
} from "./article/article-ai-state";
import { ContentFilters, useContentFilters } from "./article/content-rules";
import type { useArticleActions } from "./article-actions";
import type { ArticleEnrichmentController } from "./article-enrichment";
import type { ArticleQueueController } from "./article-queue";
import {
    readerRouteForSelection,
    readerScopeLabel,
    readerScopeUnreadCount,
} from "./reader-state";
import {
    ArticleListSkeleton,
    EmptyArticles,
    InlineError,
} from "./reader-states";
import { ReaderToolbar } from "./reader-toolbar";
import { ArticleList } from "./views/article-list";
import { ExpandedStream } from "./views/expanded-stream";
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
    // A Latin preview can hide a Cyrillic post. Prepare both faces before
    // keyboard navigation unless the queue already has every body in full.
    useEffect(() => {
        if (
            !queue.articles.some((article) => article.feedContentHtml === null)
        ) {
            return;
        }
        for (const style of ["normal", "italic"]) {
            void document.fonts?.load(
                `${style} 1em "IBM Plex Sans Variable"`,
                "Ж",
            );
        }
    }, [queue.articles]);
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

    const contentLoaded =
        queue.activeArticle !== null &&
        queue.fullContentLoadedIds.current.has(queue.activeArticle.id);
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
    // Wait for the queue to clear its article selection and apply the list filter.
    const waitingForQueue =
        returningToQueue &&
        (route.pending ||
            queue.loading ||
            (!queue.error && queue.activeArticleId !== null));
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
                readingArticle={readerOpen && queue.readingMode !== "expanded"}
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
                    (displayedMode === "expanded" ? "" : " mode-list") +
                    `${readerOpen ? " is-reading-article" : ""}`
                }
                data-scope={displayedReaderRoute.scope}
                aria-busy={queue.loading}
                inert={queue.loading && !queue.showLoading}
            >
                {queue.showLoading ? (
                    <ArticleListSkeleton mode={displayedMode} />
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
                ) : queue.readingMode !== "expanded" ? (
                    <>
                        <ArticleList
                            feeds={bootstrap.feeds}
                            singleFeed={displayedFeedId !== null}
                            key={
                                displayedMode === "grouped"
                                    ? readerPath
                                    : `${readerPath}:${readerOpen}`
                            }
                            onOpenFeed={
                                queue.readingMode === "grouped"
                                    ? openFeed
                                    : undefined
                            }
                            enabled={!queue.loading && !readerOpen}
                            loadMoreError={queue.loadMoreError}
                            articles={queue.articles}
                            activeId={queue.activeArticleId}
                            focusArticleId={returnArticle?.id}
                            onFocusArticle={clearKeyboardFocus}
                            markReadOnScroll={
                                !queue.loading &&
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
                            onLoadMore={() => void queue.loadOlderArticles()}
                            onOpen={articleActions.openArticle}
                            onMarkPassedRead={
                                articleActions.markPassedArticlesRead
                            }
                            onToggleRead={articleActions.toggleRead}
                            onToggleSave={articleActions.toggleSave}
                        />
                        <ReaderPane
                            readerOpen={readerOpen}
                            article={queue.activeArticle}
                            previousArticle={
                                readerOpen
                                    ? queue.articles[
                                          queue.activeArticleIndex - 1
                                      ]
                                    : undefined
                            }
                            nextArticle={
                                readerOpen
                                    ? queue.articles[
                                          queue.activeArticleIndex + 1
                                      ]
                                    : undefined
                            }
                            focusHeading={
                                readerOpen &&
                                !route.pending &&
                                keyboardFocus?.kind === "article" &&
                                keyboardFocus.articleId ===
                                    route.routedArticleId
                                    ? keyboardFocus.articleId
                                    : undefined
                            }
                            onFocusHeading={clearKeyboardFocus}
                            contentLoaded={contentLoaded}
                            contentError={
                                queue.activeArticle
                                    ? (articleEnrichment.articleContentErrors.get(
                                          queue.activeArticle.id,
                                      ) ?? null)
                                    : null
                            }
                            onRetryContent={
                                articleEnrichment.retryArticleContent
                            }
                            canPrevious={queue.activeArticleIndex > 0}
                            canNext={
                                queue.activeArticleIndex >= 0 &&
                                queue.queueReady &&
                                !queue.loading &&
                                !queue.loadingMore
                            }
                            fullContentVisible={
                                queue.activeArticle
                                    ? articleEnrichment.fullContentVisibleIds.has(
                                          queue.activeArticle.id,
                                      )
                                    : false
                            }
                            summaryState={
                                queue.activeArticle
                                    ? (articleEnrichment.articleSummaryStates.get(
                                          queue.activeArticle.id,
                                      ) ?? EMPTY_ARTICLE_SUMMARY_STATE)
                                    : EMPTY_ARTICLE_SUMMARY_STATE
                            }
                            translationState={
                                queue.activeArticle
                                    ? (articleEnrichment.articleTranslationStates.get(
                                          queue.activeArticle.id,
                                      ) ?? EMPTY_ARTICLE_TRANSLATION_STATE)
                                    : EMPTY_ARTICLE_TRANSLATION_STATE
                            }
                            translationLanguage={
                                bootstrap.settings.translationLanguage
                            }
                            customPrompts={bootstrap.settings.customPrompts}
                            showYouTubeDescriptions={
                                bootstrap.settings.showYouTubeDescriptions
                            }
                            onBack={articleActions.returnToQueue}
                            onPrevious={() => articleActions.moveArticle(-1)}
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
                    </>
                ) : (
                    <ExpandedStream
                        resumeReading={readerOpen && contentLoaded}
                        enabled={!queue.loading}
                        loadMoreError={queue.loadMoreError}
                        key={`expanded:${route.routedArticleId ?? readerPath}`}
                        articles={
                            route.routedArticleId !== null &&
                            queue.activeArticle
                                ? [queue.activeArticle]
                                : queue.articles
                        }
                        activeId={queue.activeArticleId}
                        topAlignedId={queue.expandedKeyboardTargetId}
                        fullContentVisibleIds={
                            articleEnrichment.fullContentVisibleIds
                        }
                        summaryStates={articleEnrichment.articleSummaryStates}
                        translationStates={
                            articleEnrichment.articleTranslationStates
                        }
                        translationLanguage={
                            bootstrap.settings.translationLanguage
                        }
                        customPrompts={bootstrap.settings.customPrompts}
                        showYouTubeDescriptions={
                            bootstrap.settings.showYouTubeDescriptions
                        }
                        markReadOnScroll={
                            !queue.loading &&
                            bootstrap.settings.markReadOnScroll
                        }
                        hasMore={
                            route.routedArticleId === null &&
                            queue.nextCursor !== null &&
                            queue.readingMode === readingMode
                        }
                        loadingMore={queue.loadingMore}
                        onLoadMore={() => void queue.loadOlderArticles()}
                        onActivate={(article) =>
                            queue.selectArticle(article.id)
                        }
                        onMarkPassedRead={articleActions.markPassedArticlesRead}
                        onToggleRead={articleActions.toggleRead}
                        onToggleSave={articleActions.toggleSave}
                        onCopy={(article) =>
                            void articleActions.copyArticleUrl(article)
                        }
                        onOpenSource={articleActions.openArticleSource}
                        onFeedAction={openFeedManagementById}
                        onToggleFullContent={(article) =>
                            void articleEnrichment.toggleFullContent(article)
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
                            route.navigate({ kind: "settings", category: "ai" })
                        }
                        onFilterSelection={filterSelectedText}
                    />
                )}
            </div>
        </ContentFilters>
    );
}
