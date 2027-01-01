import { useMutation } from "@tanstack/react-query";
import {
    AlertTriangle,
    CornerDownRight,
    ExternalLink,
    Inbox,
    ListFilter,
    LogOut,
    PanelLeftClose,
    PanelLeftOpen,
    Plus,
    RefreshCw,
    Rss,
    Settings,
    Star,
    UserRound,
    X,
} from "lucide-react";
import {
    startTransition,
    useCallback,
    useEffect,
    useLayoutEffect,
    useState,
} from "react";
import { toast } from "sonner";
import type { AddFeedSourceType, AppView } from "../../../shared/app-routes";
import type { ArticleState } from "../../../shared/article-query";
import type { BootstrapData, Feed, SessionUser } from "../../../shared/types";
import { api } from "../../api/api";
import { ApiError, errorMessage } from "../../api/api-contract";
import { ArticleCount, UnreadIndicator } from "../../library/unread-indicator";
import {
    useInterfaceState,
    useReaderPreferences,
} from "../../session/provider";
import { BrandIdentity } from "../../ui/brand";
import { IconButton, Kbd } from "../../ui/controls";
import {
    FeedDragProvider,
    useFeedDrag,
    useFeedDropTarget,
} from "../feeds/feed-drag";
import { visibleFeedStatus } from "../feeds/feed-filters";
import { useDrawerSwipe } from "./drawer-swipe";
import { jumpShortcut } from "./jump";
import {
    SidebarContextMenu,
    type SidebarContextMenuState,
} from "./sidebar-menu";
import { type ScopeButton, SidebarTree } from "./sidebar-tree";

interface SidebarProps {
    compact: boolean;
    drawerOpen: boolean;
    onClose: () => void;
    bootstrap: BootstrapData;
    user: SessionUser;
    localApp?: boolean;
    sourceUrl?: string | undefined;
    currentState: ArticleState;
    selectedFeedId: number | null;
    selectedFolderId: number | null;
    currentView: AppView;
    scopeButton: ScopeButton;
    onAddFeed: () => void;
    onAddSubscription: (sourceType: AddFeedSourceType) => void;
    onNavigate: (view: AppView) => void;
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    onRefresh: () => void;
    onSignedOut: () => void;
}

function LogoutButton({
    username,
    onSignedOut,
}: {
    username: string;
    onSignedOut: () => void;
}) {
    const logout = useMutation({
        mutationFn: api.logout,
        onSuccess: onSignedOut,
        onError: (error) => {
            if (error instanceof ApiError && error.status === 401) {
                onSignedOut();
                return;
            }
            toast.error(`Could not log out. ${errorMessage(error)}`);
        },
    });
    return (
        <button
            className="icon-button"
            type="button"
            aria-label={`Log out ${username}`}
            title="Log out"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
        >
            <LogOut aria-hidden="true" size={16} />
        </button>
    );
}

export function Sidebar(props: SidebarProps) {
    return (
        <FeedDragProvider onMoveFeed={props.onMoveFeed}>
            <SidebarContent {...props} />
        </FeedDragProvider>
    );
}

function SidebarContent({
    compact,
    drawerOpen,
    onClose,
    bootstrap,
    user,
    localApp = false,
    sourceUrl,
    currentState,
    selectedFeedId,
    selectedFolderId,
    currentView,
    scopeButton,
    onAddFeed,
    onAddSubscription,
    onNavigate,
    onRefresh,
    onSignedOut,
}: SidebarProps) {
    const setJumpOpen = useInterfaceState((state) => state.setJumpOpen);
    const feedShortcut = useReaderPreferences((state) =>
        state.articleFilters[state.readingMode] === "all" ? "g a" : "g u",
    );
    const collapsed = useReaderPreferences(
        (state) => state.desktopSidebarCollapsed,
    );
    const onToggleCollapse = useReaderPreferences(
        (state) => state.toggleDesktopSidebar,
    );
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const [contextMenu, setContextMenu] =
        useState<SidebarContextMenuState | null>(null);

    // Let React yield to the reader while mounting large subscription trees.
    const [treeReady, setTreeReady] = useState(currentView !== "reader");
    useEffect(() => {
        startTransition(() => setTreeReady(true));
    }, []);

    const { draggedFeed } = useFeedDrag();
    const hasFeedErrors = bootstrap.feeds.some(
        (feed) => visibleFeedStatus(feed) === "needs_attention",
    );
    const refreshing = bootstrap.feeds.some((feed) => feed.refreshing);
    const closeContextMenu = useCallback(() => {
        contextMenu?.trigger.focus();
        setContextMenu(null);
    }, [contextMenu]);

    const openMenu = useCallback((menu: SidebarContextMenuState) => {
        menu.trigger.focus();
        setContextMenu(menu);
    }, []);

    const drawerSwipe = useDrawerSwipe(drawerOpen, !draggedFeed, onClose);
    const { drawerRef } = drawerSwipe;
    useLayoutEffect(() => {
        if (drawerOpen) {
            drawerRef.current
                ?.querySelector<HTMLButtonElement>(".close-nav")
                ?.focus({ preventScroll: true });
        }
    }, [drawerOpen, drawerRef]);

    const {
        ref: topLevelRef,
        available: topLevelDropAvailable,
        isDropTarget: topLevelDropActive,
    } = useFeedDropTarget(null, "Top level");

    return (
        <>
            <aside
                ref={drawerRef}
                onPointerDown={drawerSwipe.onPointerDown}
                onPointerMove={drawerSwipe.onPointerMove}
                onPointerUp={drawerSwipe.onPointerUp}
                onPointerCancel={drawerSwipe.onPointerCancel}
                className={
                    `sidebar${drawerOpen ? " is-open" : ""}` +
                    `${collapsed ? " is-collapsed" : ""}` +
                    `${draggedFeed ? " is-dragging-feed" : ""}`
                }
                aria-label="Primary navigation"
                {...(drawerOpen
                    ? { role: "dialog", "aria-modal": true }
                    : { inert: compact })}
                onKeyDown={(event) => {
                    if (!drawerOpen || event.defaultPrevented || draggedFeed) {
                        return;
                    }
                    if (event.key === "Escape") {
                        event.preventDefault();
                        onClose();
                    }
                    if (event.key !== "Tab") {
                        return;
                    }
                    const controls = Array.from(
                        event.currentTarget.querySelectorAll<HTMLElement>(
                            "button:enabled, a[href]",
                        ),
                    ).filter(
                        (control) =>
                            control.tabIndex >= 0 &&
                            control.getClientRects().length > 0 &&
                            getComputedStyle(control).visibility === "visible",
                    );
                    const first = controls.at(0);
                    const last = controls.at(-1);
                    if (event.target === (event.shiftKey ? first : last)) {
                        event.preventDefault();
                        (event.shiftKey ? last : first)?.focus();
                    }
                }}
            >
                <div className="brand-row">
                    <button
                        className="brand"
                        type="button"
                        {...scopeButton(null, null)}
                    >
                        <BrandIdentity />
                    </button>
                    <IconButton
                        label={collapsed ? "Show sidebar" : "Hide sidebar"}
                        onClick={onToggleCollapse}
                        className="sidebar-collapse-button"
                    >
                        {collapsed ? (
                            <PanelLeftOpen aria-hidden="true" size={18} />
                        ) : (
                            <PanelLeftClose aria-hidden="true" size={18} />
                        )}
                    </IconButton>
                    <IconButton
                        label="Close navigation"
                        onClick={onClose}
                        className="close-nav"
                    >
                        <X aria-hidden="true" size={18} />
                    </IconButton>
                </div>

                <nav className="sidebar-navigation">
                    <ul className="nav-list quick-links">
                        <li>
                            <button
                                className="nav-item"
                                aria-current={
                                    currentView === "reader" &&
                                    currentState !== "saved" &&
                                    selectedFeedId === null &&
                                    selectedFolderId === null
                                        ? "page"
                                        : undefined
                                }
                                type="button"
                                {...scopeButton(null, null)}
                            >
                                <Inbox aria-hidden="true" size={16} />
                                <span>Feed</span>
                                <UnreadIndicator
                                    variant="navigation"
                                    count={bootstrap.counts.unread}
                                />
                                <Kbd>{feedShortcut}</Kbd>
                            </button>
                        </li>
                        <li>
                            <button
                                className="nav-item"
                                aria-current={
                                    currentView === "reader" &&
                                    currentState === "saved" &&
                                    selectedFeedId === null &&
                                    selectedFolderId === null
                                        ? "page"
                                        : undefined
                                }
                                type="button"
                                {...scopeButton(null, null, "saved")}
                            >
                                <Star aria-hidden="true" size={16} />
                                <span>Saved</span>
                                <ArticleCount count={bootstrap.counts.saved} />
                                <Kbd>g s</Kbd>
                            </button>
                        </li>
                        <li>
                            <button
                                type="button"
                                className="nav-item jump-trigger"
                                aria-haspopup="dialog"
                                aria-keyshortcuts="Meta+K Control+K"
                                onClick={() => setJumpOpen(true)}
                            >
                                <CornerDownRight aria-hidden="true" size={16} />
                                <span>Jump to…</span>
                                <Kbd>{jumpShortcut()}</Kbd>
                            </button>
                        </li>
                    </ul>

                    <div className="sidebar-scroll">
                        <fieldset
                            className={
                                "sidebar-section-heading " +
                                "sidebar-top-level-drop" +
                                `${topLevelDropAvailable ? " is-feed-drop-available" : ""}` +
                                `${topLevelDropActive ? " is-feed-drop-target" : ""}`
                            }
                            aria-label={
                                topLevelDropAvailable
                                    ? "Move feed to top level"
                                    : "Subscription actions"
                            }
                            ref={topLevelRef}
                        >
                            <span>
                                {topLevelDropActive
                                    ? "Drop at top level"
                                    : topLevelDropAvailable
                                      ? "Top level"
                                      : "Subscriptions"}
                            </span>
                            <span className="sidebar-section-actions">
                                {bootstrap.capabilities.manualRefresh ? (
                                    <button
                                        type="button"
                                        onClick={onRefresh}
                                        disabled={refreshing}
                                        aria-label="Refresh feeds"
                                        title="Refresh feeds (R)"
                                    >
                                        <RefreshCw
                                            className={refreshing ? "spin" : ""}
                                            aria-hidden="true"
                                            size={14}
                                        />
                                    </button>
                                ) : null}
                                <button
                                    type="button"
                                    aria-label="Add subscription or folder"
                                    title="Add subscription or folder"
                                    aria-haspopup="menu"
                                    aria-expanded={contextMenu?.kind === "add"}
                                    aria-controls={
                                        contextMenu?.kind === "add"
                                            ? "sidebar-add-menu"
                                            : undefined
                                    }
                                    onClick={(event) => {
                                        const trigger = event.currentTarget;
                                        const bounds =
                                            trigger.getBoundingClientRect();
                                        if (contextMenu?.kind === "add") {
                                            closeContextMenu();
                                        } else {
                                            setContextMenu({
                                                kind: "add",
                                                trigger,
                                                left: bounds.left,
                                                top: bounds.bottom + 4,
                                            });
                                        }
                                    }}
                                    onKeyDown={(event) => {
                                        if (
                                            event.key !== "ArrowDown" &&
                                            event.key !== "ArrowUp"
                                        ) {
                                            return;
                                        }
                                        event.preventDefault();
                                        event.currentTarget.click();
                                    }}
                                >
                                    <Plus aria-hidden="true" size={15} />
                                </button>
                            </span>
                        </fieldset>

                        {!treeReady ? null : bootstrap.feeds.length === 0 ? (
                            <button
                                className="sidebar-empty"
                                type="button"
                                onClick={onAddFeed}
                            >
                                <Plus aria-hidden="true" size={15} />
                                Add your first feed
                            </button>
                        ) : (
                            <SidebarTree
                                bootstrap={bootstrap}
                                currentView={currentView}
                                selectedFeedId={selectedFeedId}
                                selectedFolderId={selectedFolderId}
                                scopeButton={scopeButton}
                                onOpenMenu={openMenu}
                            />
                        )}
                    </div>
                </nav>

                <div className="sidebar-footer">
                    <button
                        data-management-focus-fallback
                        className="nav-item"
                        aria-current={
                            currentView === "feeds" ? "page" : undefined
                        }
                        type="button"
                        onClick={() => onNavigate("feeds")}
                    >
                        {hasFeedErrors ? (
                            <AlertTriangle
                                className="status-warning"
                                aria-hidden="true"
                                size={16}
                            />
                        ) : (
                            <Rss aria-hidden="true" size={16} />
                        )}
                        <span>Manage feeds</span>
                        <Kbd>g f</Kbd>
                    </button>
                    <button
                        className="nav-item"
                        aria-current={
                            currentView === "rules" ? "page" : undefined
                        }
                        type="button"
                        onClick={() => onNavigate("rules")}
                    >
                        <ListFilter aria-hidden="true" size={16} />
                        <span>Rules</span>
                        <Kbd>g r</Kbd>
                    </button>
                    <button
                        className="nav-item"
                        aria-current={
                            currentView === "settings" ? "page" : undefined
                        }
                        type="button"
                        onClick={() => onNavigate("settings")}
                    >
                        <Settings aria-hidden="true" size={16} />
                        <span>Settings</span>
                        <Kbd>g ,</Kbd>
                    </button>
                    {!localApp ? (
                        <div className="sidebar-account">
                            <span
                                className="account-name"
                                title={user.username}
                            >
                                <UserRound aria-hidden="true" size={16} />
                                <span className="truncate">
                                    {user.username}
                                </span>
                            </span>
                            <span className="sidebar-account-actions">
                                {sourceUrl ? (
                                    <a
                                        className="icon-button"
                                        href={sourceUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        aria-label="View feedfold on GitHub"
                                        title="View on GitHub"
                                    >
                                        <ExternalLink
                                            aria-hidden="true"
                                            size={16}
                                        />
                                    </a>
                                ) : null}
                                <LogoutButton
                                    username={user.username}
                                    onSignedOut={onSignedOut}
                                />
                            </span>
                        </div>
                    ) : null}
                </div>
                {contextMenu ? (
                    <SidebarContextMenu
                        state={contextMenu}
                        onClose={closeContextMenu}
                        onAddSubscription={(sourceType) => {
                            closeContextMenu();
                            onAddSubscription(sourceType);
                        }}
                        onAddFolder={(origin) => {
                            closeContextMenu();
                            setManagementRequest({
                                kind: "create-folder",
                                origin,
                            });
                        }}
                    />
                ) : null}
            </aside>
            <button
                ref={drawerSwipe.scrimRef}
                className={`nav-scrim${drawerOpen ? " is-open" : ""}`}
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                onClick={onClose}
            />
        </>
    );
}
