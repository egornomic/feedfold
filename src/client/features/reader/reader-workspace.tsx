import { type RefObject, useEffect, useLayoutEffect } from "react";
import {
    ALL_FEEDS,
    appRoutePath,
    DEFAULT_READER_ROUTE,
    feedScope,
} from "../../../shared/app-routes";
import type { Rule } from "../../../shared/rules";
import type { BootstrapData } from "../../../shared/types";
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
    const { waitingForQueue, focusArticleId } = useQueueFocus(
        route,
        queue,
        articleActions,
        readingWorkspaceRef,
    );

    function content() {
        if (queue.showLoading) {
            return (
                <ReaderSkeleton mode={readerOpen ? "article" : displayedMode} />
            );
        }
        if (waitingForQueue || (queue.loading && !queue.loadedReaderRoute)) {
            return null;
        }
        if (queue.error) {
            if (!readerOpen) {
                return (
                    <InlineError
                        title="Could not load articles"
                        detail={queue.error}
                        retry={() => void queue.loadArticles()}
                    />
                );
            }
            return (
                <InlineError
                    title="Could not load the article"
                    detail={queue.error}
                    {...(queue.missingArticle
                        ? { back: articleActions.returnToQueue }
                        : { retry: queue.retryRoutedArticle })}
                />
            );
        }
        if (queue.articles.length === 0) {
            return (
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
            );
        }
        return (
            <>
                {(!readerOpen || displayedMode === "grouped") && (
                    <ArticleList
                        key={readerPath}
                        bootstrap={bootstrap}
                        queue={queue}
                        actions={articleActions}
                        singleFeed={displayedReaderRoute.scope === "feed"}
                        onOpenFeed={openFeed}
                        enabled={!queue.loading && !readerOpen}
                        focusArticleId={focusArticleId}
                        hasMore={
                            queue.hasMore && queue.readingMode === readingMode
                        }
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
        );
    }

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
                {content()}
            </div>
        </ContentFilters>
    );
}

function useQueueFocus(
    route: ReaderNavigation,
    queue: ArticleQueueController,
    { keyboardFocus, clearKeyboardFocus }: ArticleActions,
    workspace: ReaderWorkspaceProps["readingWorkspaceRef"],
) {
    const returning =
        keyboardFocus?.kind === "queue" &&
        route.route.kind === "reader" &&
        appRoutePath(route.route) === keyboardFocus.path;
    const waitingForQueue = returning && (route.pending || queue.loading);
    const restore = returning && !waitingForQueue;
    let focusArticleId: number | undefined;
    if (restore) {
        const { articleId, index } = keyboardFocus;
        // If a refresh removed the article, focus the nearest remaining row.
        const fallback = Math.max(
            0,
            Math.min(index, queue.articles.length - 1),
        );
        focusArticleId =
            queue.articles.find((article) => article.id === articleId)?.id ??
            queue.articles[fallback]?.id;
    }
    useLayoutEffect(() => {
        if (restore && (focusArticleId === undefined || queue.error)) {
            workspace.current?.querySelector("button")?.focus();
            clearKeyboardFocus();
        }
    }, [clearKeyboardFocus, queue.error, workspace, focusArticleId, restore]);
    return { waitingForQueue, focusArticleId };
}
