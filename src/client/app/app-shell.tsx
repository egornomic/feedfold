import { useQueryClient } from "@tanstack/react-query";
import {
    type FormEvent,
    lazy,
    Suspense,
    useCallback,
    useDeferredValue,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { toast as showToast } from "sonner";
import type { AddFeedSourceType, AppView } from "../../shared/app-routes";
import {
    appRoutePath,
    DEFAULT_READER_ROUTE,
    type ReaderRoute,
    routeAfterFeedDeletion,
} from "../../shared/app-routes";
import type {
    Article,
    ArticleState,
    Feed,
    ReadingMode,
    SessionUser,
} from "../../shared/types";
import { errorMessage } from "../api/api";
import { articlePagesQuery } from "../api/query";
import type { FeedActionHandler } from "../features/feeds/feed-management";
import { folderPathLabel } from "../features/feeds/folder-hierarchy";
import { JumpDialog } from "../features/navigation/jump-dialog";
import { Sidebar } from "../features/navigation/sidebar";
import { useArticleActions } from "../features/reader/article-actions";
import { useArticleEnrichment } from "../features/reader/article-enrichment";
import { useArticleQueue } from "../features/reader/article-queue";
import {
    counterMutationsForFeed,
    usePendingSettings,
    useReaderData,
} from "../features/reader/reader-data";
import {
    filterRuleName,
    readerPageQuery,
    readerRouteForSelection,
    refreshFeedIds,
} from "../features/reader/reader-state";
import { ReaderWorkspace } from "../features/reader/reader-workspace";
import type { RuleFormDraft } from "../features/rules/rule-form-types";
import { isDesktopApp } from "../platform/desktop";
import { useDelayedPending, usePreloadOnIntent } from "../ui/loading";
import { type AnimationOrigin, interactionMotionIsInstant } from "../ui/motion";
import { SessionLoading, StartupError } from "../ui/startup";
import { ReaderToaster } from "./reader-toaster";
import { useAppRoute } from "./route";
import {
    SessionStateProvider,
    useInterfaceState,
    useReaderPreferences,
} from "./session-state";
import { useAppShortcuts } from "./shortcuts";

import "../features/management/common.css";
import "../features/navigation/sidebar.css";
import "../features/reader/reader-toolbar.css";
import "../features/reader/reader.css";
import "../styles/responsive.css";

const APP_BASE_PATH = import.meta.env.BASE_URL;
const DEMO_SOURCE_URL =
    (import.meta as ImportMeta & { env?: { VITE_FEEDFOLD_DEMO?: string } }).env
        ?.VITE_FEEDFOLD_DEMO === "true"
        ? "https://github.com/egornomic/feedfold"
        : undefined;
const FeedsPage = lazy(() => import("../features/management/feeds"));
const AddFeedPage = lazy(() => import("../features/management/add-feed"));
const RulesPage = lazy(() => import("../features/management/rules"));
const SettingsPage = lazy(() => import("../features/management/settings"));
const ShortcutHelp = lazy(() => import("../features/management/shortcut-help"));
const ContextManagementDialog = lazy(
    () => import("../features/management/context-dialog"),
);

interface AppShellProps {
    user: SessionUser;
    onLogout: () => Promise<void>;
    onAccountDeleted: () => void;
}

export default function AppShell(props: AppShellProps) {
    return (
        <SessionStateProvider userId={props.user.id}>
            <AppShellContent {...props} />
            <ReaderToaster />
        </SessionStateProvider>
    );
}

function AppShellContent({ user, onLogout, onAccountDeleted }: AppShellProps) {
    const readingMode = useReaderPreferences((state) => state.readingMode);
    const articleFilters = useReaderPreferences(
        (state) => state.articleFilters,
    );
    const filter = articleFilters[readingMode] ?? "unread";
    const route = useAppRoute(APP_BASE_PATH, filter);
    const setReadingMode = useReaderPreferences(
        (state) => state.setReadingMode,
    );
    const desktopSidebarCollapsed = useReaderPreferences(
        (state) => state.desktopSidebarCollapsed,
    );
    const managementRequest = useInterfaceState(
        (state) => state.managementRequest,
    );
    const shortcutHelpOpen = useInterfaceState(
        (state) => state.shortcutHelpOpen,
    );
    const shortcutHelpOrigin = useInterfaceState(
        (state) => state.shortcutHelpOrigin,
    );
    const setSearchOpen = useInterfaceState((state) => state.setSearchOpen);
    const rememberDestination = useReaderPreferences(
        (state) => state.rememberDestination,
    );
    const { scope, scopeId } = route.readerRoute;
    useEffect(() => {
        if (scopeId !== null) {
            rememberDestination(`${scope}:${scopeId}`);
        }
    }, [rememberDestination, scope, scopeId]);
    const navOpen = useInterfaceState((state) => state.navOpen);
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    const setShortcutHelpOpen = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const openFeedManagement = useInterfaceState(
        (state) => state.openFeedManagement,
    );
    const {
        data: dataResource,
        bootstrap: bootstrapResult,
        rules: rulesResult,
        mutationRevision,
    } = useReaderData();
    const confirmedBootstrap = bootstrapResult.data ?? null;
    const { bootstrap, pendingSettings } = usePendingSettings(
        user.id,
        confirmedBootstrap,
    );
    const bootstrapError = bootstrapResult.error
        ? errorMessage(bootstrapResult.error)
        : null;
    const rules = rulesResult.data ?? null;
    const rulesLoading = rulesResult.isPending;
    const rulesError = rulesResult.error
        ? errorMessage(rulesResult.error)
        : null;
    const [ruleDraft, setRuleDraft] = useState<RuleFormDraft | null>(null);
    const ruleDraftId = useRef(0);
    const ruleReturnRoute = useRef<ReaderRoute | null>(null);
    const bootstrapRef = useRef(bootstrap);
    const mainRef = useRef<HTMLElement>(null);
    const readingWorkspaceRef = useRef<HTMLDivElement>(null);
    bootstrapRef.current = bootstrap;

    const [compact, setCompact] = useState(
        () => window.matchMedia("(max-width: 1020px)").matches,
    );
    const drawerOpen = compact && navOpen;
    const drawerLocation = useRef<string | null>(null);

    useEffect(() => {
        const viewport = window.matchMedia("(max-width: 1020px)");
        const update = () => {
            setCompact(viewport.matches);
            if (!viewport.matches) {
                setNavOpen(false);
            }
        };
        viewport.addEventListener("change", update);
        update();
        return () => viewport.removeEventListener("change", update);
    }, [setNavOpen]);

    useLayoutEffect(() => {
        if (drawerOpen) {
            drawerLocation.current = window.location.href;
            return;
        }
        if (compact && drawerLocation.current === window.location.href) {
            mainRef.current
                ?.querySelector<HTMLButtonElement>(".menu-button")
                ?.focus({ preventScroll: true });
        }
        drawerLocation.current = null;
    }, [compact, drawerOpen]);

    const queue = useArticleQueue({
        route,
        mutationRevision,
        enabled: true,
        groupRelatedArticles: bootstrap?.settings.groupRelatedArticles === true,
        readingMode,
        onReadingModeChange: setReadingMode,
        showToast,
    });
    const articleEnrichment = useArticleEnrichment({
        // Reload the queue in its new order only after the server saves it.
        bootstrap: confirmedBootstrap,
        queue,
        dataResource,
        showToast,
    });
    const articleActions = useArticleActions({
        queue,
        route,
        dataResource,
        showToast,
    });
    const showRouteLoading = useDelayedPending(
        route.pending,
        appRoutePath(route.current()),
    );
    const readerOpen = route.routedArticleId !== null;
    const displayedReaderRoute =
        route.route.kind === "reader" && !queue.showLoading && !queue.error
            ? (queue.loadedReaderRoute ?? route.readerRoute)
            : route.readerRoute;

    useEffect(() => {
        if (route.route) {
            setNavOpen(false);
        }
    }, [route.route, setNavOpen]);

    // Keep the loading screen mounted if the first route still needs a lazy
    // screen or the article filter parser. Later navigation has its own transition.
    const ready = useDeferredValue(!!bootstrap, false);
    const loading = !bootstrap || !ready;
    const [focusQueue, setFocusQueue] = useState(false);
    useLayoutEffect(() => {
        if (focusQueue && !route.pending && !loading) {
            mainRef.current?.focus();
            setFocusQueue(false);
        }
    }, [focusQueue, loading, route.pending]);

    const previousPage = useRef<string | null>(null);
    useLayoutEffect(() => {
        if (loading) {
            return;
        }
        const previous = previousPage.current;
        previousPage.current = route.route.kind;
        if (
            previous !== route.route.kind &&
            interactionMotionIsInstant() &&
            document.activeElement === document.body &&
            route.route.kind !== "article"
        ) {
            const main = mainRef.current;
            const selectedTab = main?.querySelector<HTMLButtonElement>(
                '[role="tab"][aria-selected="true"]',
            );
            (selectedTab ?? main)?.focus();
        }
    }, [loading, route.route.kind]);

    const { current, navigate, readerRoute } = route;
    const client = useQueryClient();
    const onIntent = usePreloadOnIntent();
    const prepareScope = useCallback(
        (target: ReaderRoute, speculative: boolean) => {
            const query = readerPageQuery(target, readingMode);
            if (client.isMutating(counterMutationsForFeed(query.feedId))) {
                return;
            }
            const options = articlePagesQuery(query);
            if (!client.getQueryData(options.queryKey)) {
                void client.prefetchInfiniteQuery(
                    speculative ? { ...options, retry: false } : options,
                );
            }
        },
        [client, readingMode],
    );
    const selectScope = useCallback(
        (
            feedId: number | null,
            folderId: number | null,
            state: ArticleState = filter,
            search = readerRoute.search,
        ) => {
            const nextRoute = readerRouteForSelection(
                state,
                feedId,
                folderId,
                search,
            );
            if (appRoutePath(current()) === appRoutePath(nextRoute)) {
                setNavOpen(false);
                return;
            }
            prepareScope(nextRoute, false);
            navigate(nextRoute);
            setNavOpen(false);
        },
        [
            current,
            filter,
            navigate,
            prepareScope,
            readerRoute.search,
            setNavOpen,
        ],
    );
    const scopeButton = useCallback(
        (
            feedId: number | null,
            folderId: number | null,
            state: ArticleState = filter,
        ) => ({
            ...onIntent(() =>
                prepareScope(
                    readerRouteForSelection(
                        state,
                        feedId,
                        folderId,
                        readerRoute.search,
                    ),
                    true,
                ),
            ),
            onClick: () => selectScope(feedId, folderId, state),
        }),
        [filter, onIntent, prepareScope, readerRoute.search, selectScope],
    );

    const navigateTo = useCallback(
        (view: AppView) => {
            route.navigateToView(view);
            setNavOpen(false);
        },
        [route, setNavOpen],
    );

    const openAddFeed = useCallback(() => {
        route.navigate({ kind: "add-feed", sourceUrl: "" });
        setNavOpen(false);
    }, [route, setNavOpen]);

    const submitSearch = useCallback(
        (event: FormEvent) => {
            event.preventDefault();
            route.navigate(
                readerRouteForSelection(
                    route.readerRoute.state,
                    route.readerRoute.scope === "feed"
                        ? route.readerRoute.scopeId
                        : null,
                    route.readerRoute.scope === "folder"
                        ? route.readerRoute.scopeId
                        : null,
                    route.searchInput.trim(),
                ),
            );
        },
        [route],
    );

    const filterSelectedText = useCallback(
        (article: Article, text: string, origin: AnimationOrigin) => {
            const pattern = text.replace(/\s+/g, " ").trim();
            if (!pattern) {
                return;
            }
            ruleDraftId.current += 1;
            setRuleDraft({
                id: ruleDraftId.current,
                name: filterRuleName(pattern),
                article,
                origin,
                articleIndex: Math.max(
                    0,
                    queue.articles.findIndex((item) => item.id === article.id),
                ),
                feedId: article.feedId,
                field: "any",
                pattern,
            });
            ruleReturnRoute.current = route.readerRoute;
            route.openRulesFromArticle(route.readerRoute);
        },
        [queue.articles, route],
    );

    const returnToContextArticle = useCallback(
        (draft: RuleFormDraft) => {
            const returnRoute = ruleReturnRoute.current ?? route.readerRoute;
            queue.preserveContextArticle(
                draft.article,
                draft.articleIndex,
                returnRoute,
            );
            route.returnToContextArticle(draft.article.id, returnRoute);
        },
        [queue, route],
    );

    const openFeedManagementById = useCallback<FeedActionHandler<number>>(
        (feedId, action, origin) => {
            const feed = bootstrap?.feeds.find(
                (candidate) => candidate.id === feedId,
            );
            if (feed) {
                openFeedManagement(feed, action, origin);
            }
        },
        [bootstrap, openFeedManagement],
    );

    const moveFeed = useCallback(
        async (feed: Feed, folderId: number | null): Promise<boolean> => {
            try {
                await dataResource.updateFeed(feed.id, { folderId });
                const destination = folderPathLabel(
                    folderId,
                    bootstrapRef.current?.folders ?? [],
                );
                showToast(`Moved ${feed.title} to ${destination}`);
                return true;
            } catch (error) {
                showToast(
                    `Could not move ${feed.title}: ${errorMessage(error)}`,
                );
                return false;
            }
        },
        [dataResource],
    );

    const unsubscribeFromFeed = useCallback(
        async (feed: Feed): Promise<boolean> => {
            try {
                await dataResource.deleteFeed(feed.id);
                showToast(`Unsubscribed from ${feed.title}`);
                const currentRoute = route.current();
                const readerRoute =
                    currentRoute.kind === "reader" ||
                    currentRoute.kind === "article"
                        ? route.readerRoute
                        : DEFAULT_READER_ROUTE;
                const nextRoute = routeAfterFeedDeletion(
                    currentRoute,
                    readerRoute,
                    feed.id,
                );
                queue.invalidate();
                if (nextRoute) {
                    route.navigate(nextRoute, "replace");
                }
                return true;
            } catch (error) {
                showToast(
                    `Could not unsubscribe from ${feed.title}: ${errorMessage(error)}`,
                );
                return false;
            }
        },
        [dataResource, queue, route],
    );

    const refresh = useCallback(
        async (feedId?: number, forceAll = false) => {
            if (!bootstrap?.capabilities.manualRefresh) {
                return;
            }
            const selectedFeedId =
                route.readerRoute.scope === "feed"
                    ? route.readerRoute.scopeId
                    : null;
            const selectedFolderId =
                route.readerRoute.scope === "folder"
                    ? route.readerRoute.scopeId
                    : null;
            const ids = forceAll
                ? undefined
                : refreshFeedIds(
                      bootstrap,
                      feedId ?? selectedFeedId,
                      selectedFolderId,
                  );
            try {
                const { result, settled } =
                    await dataResource.beginRefresh(ids);
                const progress = result.requested
                    ? {
                          id: showToast(
                              `Refreshing ${result.requested} ${result.requested === 1 ? "feed" : "feeds"}`,
                          ),
                      }
                    : {};
                const outcome = await settled;
                if (outcome.kind === "unconfirmed") {
                    showToast(
                        "Could not confirm the refresh. Check your connection and try again.",
                        progress,
                    );
                } else if (outcome.kind === "finished") {
                    const { refreshed, total } = outcome;
                    if (!total) {
                        showToast("No active feeds to refresh", progress);
                    } else if (refreshed === total) {
                        showToast(
                            total === 1 ? "Feed refreshed" : "Feeds refreshed",
                            progress,
                        );
                    } else {
                        showToast(
                            total === 1
                                ? "Could not refresh the feed. Check Feed settings."
                                : `Refreshed ${refreshed} of ${total} feeds`,
                            progress,
                        );
                    }
                }
            } catch (error) {
                showToast(`Could not refresh feeds: ${errorMessage(error)}`);
            }
        },
        [bootstrap, dataResource, route.readerRoute],
    );

    const changeReadingMode = useCallback(
        (mode: ReadingMode) => {
            const target = current();
            // Keep explicit links intact. Only Grouped defaults to All.
            const nextFilter =
                articleFilters[mode] ??
                (readingMode === "grouped" && readerRoute.state === filter
                    ? "unread"
                    : readerRoute.state);
            if (
                mode !== readingMode &&
                (readerRoute.state === "all" ||
                    readerRoute.state === "unread") &&
                readerRoute.state !== nextFilter
            ) {
                const next = { ...readerRoute, state: nextFilter };
                if (target.kind === "article") {
                    route.setArticleContext(next);
                } else if (target.kind === "reader") {
                    navigate(next, "replace");
                }
            }
            setReadingMode(mode);
        },
        [
            articleFilters,
            current,
            filter,
            navigate,
            readerRoute,
            route.setArticleContext,
            readingMode,
            setReadingMode,
        ],
    );

    const scrollArticlePage = useCallback(
        (direction: 1 | -1): boolean => {
            const workspace = readingWorkspaceRef.current;
            if (!workspace || route.view !== "reader") {
                return false;
            }
            const scrollContainer = workspace.querySelector<HTMLElement>(
                ".article-swipe-layer.is-active",
            );
            if (!scrollContainer) {
                return false;
            }
            scrollContainer.scrollTop +=
                direction * scrollContainer.clientHeight * 0.85;
            return true;
        },
        [route.view],
    );

    useAppShortcuts({
        bootstrap,
        drawerOpen,
        route,
        queue,
        articleActions,
        articleEnrichment,
        selectScope,
        navigateTo,
        refresh,
        scrollArticlePage,
        changeReadingMode,
    });

    if (loading) {
        return bootstrapError ? (
            <StartupError
                message={bootstrapError}
                retry={() => void dataResource.loadBootstrap()}
            />
        ) : (
            <SessionLoading />
        );
    }

    const selectedFeedId =
        route.readerRoute.scope === "feed" ? route.readerRoute.scopeId : null;
    const selectedFolderId =
        route.readerRoute.scope === "folder" ? route.readerRoute.scopeId : null;
    return (
        <div
            className={
                "app-shell" +
                `${route.view === "reader" ? "" : " is-management-view"}` +
                `${readerOpen ? " is-reading-article" : ""}` +
                `${desktopSidebarCollapsed ? " is-sidebar-collapsed" : ""}`
            }
        >
            <a className="skip-link" href="#main-content" inert={drawerOpen}>
                {route.view === "reader"
                    ? "Skip to articles"
                    : "Skip to main content"}
            </a>
            <Sidebar
                compact={compact}
                drawerOpen={drawerOpen}
                onClose={() => setNavOpen(false)}
                bootstrap={bootstrap}
                user={user}
                localApp={isDesktopApp()}
                sourceUrl={DEMO_SOURCE_URL}
                currentState={route.readerRoute.state}
                selectedFeedId={selectedFeedId}
                selectedFolderId={selectedFolderId}
                currentView={
                    route.view === "reader" &&
                    route.readerRoute.state === "hidden"
                        ? "rules"
                        : route.view
                }
                scopeButton={scopeButton}
                onAddFeed={openAddFeed}
                onAddSubscription={(sourceType: AddFeedSourceType) => {
                    route.navigate({
                        kind: "add-feed",
                        sourceUrl: "",
                        sourceType,
                    });
                    setNavOpen(false);
                }}
                onNavigate={navigateTo}
                onMoveFeed={moveFeed}
                onRefresh={() => void refresh()}
                onLogout={onLogout}
            />

            <JumpDialog
                bootstrap={bootstrap}
                onJump={({ scope, id }) => {
                    setFocusQueue(true);
                    setSearchOpen(false);
                    route.setSearchInput("");
                    selectScope(
                        scope === "feed" ? id : null,
                        scope === "folder" ? id : null,
                        filter,
                        "",
                    );
                }}
            />
            {showRouteLoading ? (
                <div className="route-loading-status" role="status">
                    Opening page…
                </div>
            ) : null}
            <main
                ref={mainRef}
                id="main-content"
                className="main-column"
                tabIndex={-1}
                onFocus={({ target, currentTarget, relatedTarget }) => {
                    if (target === currentTarget) {
                        currentTarget.toggleAttribute(
                            "data-skip-target",
                            relatedTarget?.matches(".skip-link") ?? false,
                        );
                    }
                }}
                // Article transitions remain interactive so a swipe can reverse mid-animation.
                inert={
                    drawerOpen ||
                    (route.pending &&
                        (route.route.kind !== route.current().kind ||
                            (route.route.kind !== "article" &&
                                route.route.kind !== "settings")))
                }
                aria-busy={route.pending}
            >
                {route.view === "reader" ? (
                    <ReaderWorkspace
                        bootstrap={bootstrap}
                        rules={rulesLoading ? null : (rules ?? [])}
                        queue={queue}
                        articleActions={articleActions}
                        articleEnrichment={articleEnrichment}
                        route={route}
                        displayedReaderRoute={displayedReaderRoute}
                        readerOpen={readerOpen}
                        readingWorkspaceRef={readingWorkspaceRef}
                        selectScope={selectScope}
                        submitSearch={submitSearch}
                        changeReadingMode={changeReadingMode}
                        refresh={refresh}
                        openAddFeed={openAddFeed}
                        openFeedManagementById={openFeedManagementById}
                        filterSelectedText={filterSelectedText}
                    />
                ) : route.route.kind === "add-feed" ? (
                    <AddFeedPage
                        userId={user.id}
                        bootstrap={bootstrap}
                        initialSourceUrl={route.route.sourceUrl}
                        initialSourceType={route.route.sourceType}
                        mutations={dataResource}
                        onBack={() =>
                            route.navigate({ kind: "feeds" }, "replace")
                        }
                        onYouTubeSettings={() =>
                            route.navigate({
                                kind: "settings",
                                category: "feeds",
                            })
                        }
                        showToast={showToast}
                    />
                ) : route.view === "feeds" ? (
                    <FeedsPage
                        bootstrap={bootstrap}
                        mutations={dataResource}
                        onAddFeed={openAddFeed}
                        onRefresh={(feedId) => void refresh(feedId)}
                        onMoveFeed={moveFeed}
                        showToast={showToast}
                    />
                ) : route.view === "rules" ? (
                    <RulesPage
                        bootstrap={bootstrap}
                        rules={rules}
                        loading={rulesLoading}
                        error={rulesError}
                        draft={ruleDraft}
                        mutations={dataResource}
                        onShowHidden={() =>
                            route.navigate({
                                ...DEFAULT_READER_ROUTE,
                                state: "hidden",
                            })
                        }
                        onClearDraft={() => setRuleDraft(null)}
                        onReturnToArticle={returnToContextArticle}
                        onRetry={() => dataResource.reload()}
                        showToast={showToast}
                    />
                ) : (
                    <SettingsPage
                        userId={user.id}
                        category={
                            route.route.kind === "settings"
                                ? route.route.category
                                : "appearance"
                        }
                        settings={bootstrap.settings}
                        pending={pendingSettings}
                        aiSettings={bootstrap.aiSettings}
                        mutations={dataResource}
                        onCategory={(category, historyMode) =>
                            route.navigate(
                                { kind: "settings", category },
                                historyMode,
                            )
                        }
                        onSettings={articleEnrichment.applySettings}
                        onAiSettings={articleEnrichment.applyAiSettings}
                        onAccountDeleted={onAccountDeleted}
                        showToast={showToast}
                    />
                )}
            </main>

            <Suspense fallback={null}>
                <ShortcutHelp
                    open={shortcutHelpOpen}
                    origin={shortcutHelpOrigin}
                    enabled={bootstrap.settings.singleKeyShortcuts}
                    groupRelatedArticles={
                        bootstrap.settings.groupRelatedArticles
                    }
                    manualRefreshEnabled={bootstrap.capabilities.manualRefresh}
                    onOpenChange={setShortcutHelpOpen}
                />
            </Suspense>
            {managementRequest ? (
                <Suspense fallback={null}>
                    <ContextManagementDialog
                        key={
                            "feedId" in managementRequest
                                ? `${managementRequest.kind}:${managementRequest.feedId}`
                                : "folderId" in managementRequest
                                  ? `${managementRequest.kind}:${managementRequest.folderId}`
                                  : "parentId" in managementRequest
                                    ? `${managementRequest.kind}:${managementRequest.parentId}`
                                    : managementRequest.kind
                        }
                        request={managementRequest}
                        bootstrap={bootstrap}
                        mutations={dataResource}
                        onClose={() => setManagementRequest(null)}
                        onRefresh={(feedId) => refresh(feedId)}
                        onMoveFeed={moveFeed}
                        onUnsubscribe={unsubscribeFromFeed}
                        showToast={showToast}
                    />
                </Suspense>
            ) : null}
        </div>
    );
}
