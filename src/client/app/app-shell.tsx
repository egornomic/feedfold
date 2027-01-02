import "./app-shell.css";
import { useQueryClient } from "@tanstack/react-query";
import {
    lazy,
    Suspense,
    useCallback,
    useDeferredValue,
    useMemo,
    useRef,
} from "react";
import { appRoutePath, DEFAULT_READER_ROUTE } from "../../shared/app-routes";
import type { SessionUser } from "../../shared/auth";
import { errorMessage } from "../api/api-contract";
import { JumpDialog } from "../features/navigation/jump-dialog";
import { usePageFocus } from "../features/navigation/page-focus";
import { Sidebar } from "../features/navigation/sidebar";
import { useArticleActions } from "../features/reader/article-actions";
import { useArticleEnrichment } from "../features/reader/article-enrichment";
import { useArticleQueue } from "../features/reader/article-queue";
import { useReaderNavigation } from "../features/reader/navigation";
import { ReaderWorkspace } from "../features/reader/reader-workspace";
import type { RuleFormDraft } from "../features/rules/rule-draft";
import { LibraryEditsContext, libraryEdits } from "../library/edits";
import { usePendingSettings } from "../library/settings";
import { useLibrary } from "../library/use-library";
import { isDesktopApp } from "../platform/desktop";
import {
    SessionStateProvider,
    useInterfaceState,
    useReaderPreferences,
} from "../session/provider";
import { useDelayedPending } from "../ui/loading";
import { SessionLoading, StartupError } from "../ui/startup";
import { ReaderToaster } from "./reader-toaster";
import { useAppShortcuts } from "./shortcuts";

const DEMO_SOURCE_URL =
    (import.meta as ImportMeta & { env?: { VITE_FEEDFOLD_DEMO?: string } }).env
        ?.VITE_FEEDFOLD_DEMO === "true"
        ? "https://github.com/egornomic/feedfold"
        : undefined;
const FeedsPage = lazy(() => import("../features/feeds/feeds"));
const OpmlReport = lazy(() => import("../features/feeds/opml"));
const AddFeedPage = lazy(() => import("../features/feeds/add-feed"));
const RulesPage = lazy(() => import("../features/rules/rules"));
const SettingsPage = lazy(() => import("../features/settings/settings"));
const ShortcutHelp = lazy(() => import("../features/navigation/shortcut-help"));
const LibraryDialog = lazy(() => import("./library-dialog"));

interface AppShellProps {
    user: SessionUser;
    onSignedOut: () => void;
}

export default function AppShell(props: AppShellProps) {
    return (
        <SessionStateProvider userId={props.user.id}>
            <AppShellContent {...props} />
            <ReaderToaster />
        </SessionStateProvider>
    );
}

function AppShellContent({ user, onSignedOut }: AppShellProps) {
    const route = useReaderNavigation();
    const desktopSidebarCollapsed = useReaderPreferences(
        (state) => state.desktopSidebarCollapsed,
    );
    const managementRequest = useInterfaceState(
        (state) => state.managementRequest,
    );
    const opmlReport = useInterfaceState((state) => state.opmlReport);
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const { bootstrap: bootstrapResult, rules: rulesResult } = useLibrary();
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
    const readingWorkspaceRef = useRef<HTMLDivElement>(null);

    const queue = useArticleQueue({
        route,
        groupRelatedArticles: bootstrap?.settings.groupRelatedArticles === true,
        library: confirmedBootstrap,
    });
    const articleEnrichment = useArticleEnrichment({
        article: queue.activeArticle,
        listKey: queue.listKey,
        bootstrap: confirmedBootstrap,
    });
    const articleActions = useArticleActions({
        queue,
        route,
    });
    const showRouteLoading = useDelayedPending(
        route.pending,
        appRoutePath(route.current()),
    );
    const readerOpen = route.routedArticleId !== null;
    // Keep the loading screen mounted if the first route still needs a lazy
    // screen or the article filter parser. Later navigation has its own transition.
    const ready = useDeferredValue(!!bootstrap, false);
    const loading = !bootstrap || !ready;
    const { compact, drawerOpen, closeDrawer, mainRef, focusAfterJump } =
        usePageFocus(route, loading);

    const returnToContextArticle = useCallback(
        (draft: RuleFormDraft) => {
            const { returnRoute } = draft;
            queue.preserveContextArticle(
                draft.article,
                draft.articleIndex,
                returnRoute,
            );
            route.returnToContextArticle(draft.article.id, returnRoute);
        },
        [queue, route],
    );

    const client = useQueryClient();
    const edits = useMemo(
        () => libraryEdits(client, queue.reconcile),
        [client, queue.reconcile],
    );

    function onUnsubscribed(feedId: number) {
        const current = route.current();
        if (
            current.kind === "article" &&
            queue.activeArticle?.id === current.articleId &&
            queue.activeArticle.feedId === feedId
        ) {
            route.navigate(route.readerRoute, "replace");
        }
    }

    useAppShortcuts({
        bootstrap,
        drawerOpen,
        route,
        queue,
        articleActions,
        articleEnrichment,
        readingWorkspaceRef,
    });

    if (loading) {
        return bootstrapError ? (
            <StartupError
                message={bootstrapError}
                retry={() => void bootstrapResult.refetch()}
            />
        ) : (
            <SessionLoading />
        );
    }

    return (
        <LibraryEditsContext value={edits}>
            <div
                className={
                    "app-shell" +
                    `${route.view === "reader" ? "" : " is-management-view"}` +
                    `${readerOpen ? " is-reading-article" : ""}` +
                    `${desktopSidebarCollapsed ? " is-sidebar-collapsed" : ""}`
                }
            >
                <a
                    className="skip-link"
                    href="#main-content"
                    inert={drawerOpen}
                >
                    {route.view === "reader"
                        ? "Skip to articles"
                        : "Skip to main content"}
                </a>
                <Sidebar
                    compact={compact}
                    drawerOpen={drawerOpen}
                    onClose={closeDrawer}
                    bootstrap={bootstrap}
                    user={user}
                    localApp={isDesktopApp}
                    sourceUrl={DEMO_SOURCE_URL}
                    selection={route.readerRoute}
                    currentView={
                        route.view === "reader" &&
                        route.readerRoute.state === "hidden"
                            ? "rules"
                            : route.view
                    }
                    scopeButton={route.scopeButton}
                    onAddSubscription={route.addSubscription}
                    onNavigate={route.navigateToView}
                    onSignedOut={onSignedOut}
                />

                <JumpDialog
                    bootstrap={bootstrap}
                    onJump={(destination) => {
                        focusAfterJump();
                        route.jumpTo(destination);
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
                            readingWorkspaceRef={readingWorkspaceRef}
                        />
                    ) : route.route.kind === "add-feed" ? (
                        <AddFeedPage
                            bootstrap={bootstrap}
                            initialSourceUrl={route.route.sourceUrl}
                            sourceType={route.route.sourceType}
                            onSourceChange={route.addSubscription}
                            onBack={() =>
                                route.navigate({ kind: "feeds" }, "replace")
                            }
                        />
                    ) : route.view === "feeds" ? (
                        <FeedsPage
                            bootstrap={bootstrap}
                            onAddFeed={() => route.addSubscription()}
                        />
                    ) : route.view === "rules" ? (
                        <RulesPage
                            bootstrap={bootstrap}
                            rules={rules}
                            loading={rulesLoading}
                            error={rulesError}
                            draft={route.ruleDraft}
                            onShowHidden={() =>
                                route.navigate({
                                    ...DEFAULT_READER_ROUTE,
                                    state: "hidden",
                                })
                            }
                            onReturnToArticle={returnToContextArticle}
                            onRetry={() => void rulesResult.refetch()}
                        />
                    ) : (
                        <SettingsPage
                            userId={user.id}
                            category={
                                route.route.kind === "settings"
                                    ? route.route.category
                                    : "appearance"
                            }
                            bootstrap={bootstrap}
                            pending={pendingSettings}
                            onCategory={(category, historyMode) =>
                                route.navigate(
                                    { kind: "settings", category },
                                    historyMode,
                                )
                            }
                            onAccountDeleted={onSignedOut}
                        />
                    )}
                </main>

                <Suspense fallback={null}>
                    <ShortcutHelp
                        enabled={bootstrap.settings.singleKeyShortcuts}
                        groupRelatedArticles={
                            bootstrap.settings.groupRelatedArticles
                        }
                        manualRefreshEnabled={
                            bootstrap.capabilities.manualRefresh
                        }
                    />
                </Suspense>
                {opmlReport && !managementRequest && (
                    <Suspense fallback={null}>
                        <OpmlReport result={opmlReport} />
                    </Suspense>
                )}
                {managementRequest ? (
                    <Suspense fallback={null}>
                        <LibraryDialog
                            key={
                                "feedId" in managementRequest
                                    ? `${managementRequest.kind}:${managementRequest.feedId}`
                                    : "folderId" in managementRequest
                                      ? `${managementRequest.kind}:${managementRequest.folderId}`
                                      : managementRequest.kind
                            }
                            request={managementRequest}
                            bootstrap={bootstrap}
                            onClose={() => setManagementRequest(null)}
                            onUnsubscribed={onUnsubscribed}
                        />
                    </Suspense>
                ) : null}
            </div>
        </LibraryEditsContext>
    );
}
