import {
    AlertTriangle,
    ChevronDown,
    ChevronRight,
    CornerDownRight,
    Ellipsis,
    ExternalLink,
    Folder,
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
    memo,
    startTransition,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useState,
} from "react";
import type { AddFeedSourceType, AppView } from "../../../shared/app-routes";
import type { ArticleState } from "../../../shared/article-query";
import type {
    BootstrapData,
    Feed,
    Folder as FolderType,
    SessionUser,
} from "../../../shared/types";
import { ArticleCount, UnreadIndicator } from "../../library/unread-indicator";
import type {
    FeedActionHandler,
    FolderActionHandler,
} from "../../session/interface";
import {
    useInterfaceState,
    useReaderPreferences,
} from "../../session/provider";
import { BrandIdentity } from "../../ui/brand";
import { IconButton, Kbd } from "../../ui/controls";
import { Menu, MenuItem, MenuPopup } from "../../ui/menu";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";
import {
    FeedDragProvider,
    type FeedDragState,
    useFeedDrag,
    useFeedDraggable,
    useFeedDropTarget,
} from "../feeds/feed-drag";
import { FEED_STATUS_LABELS, visibleFeedStatus } from "../feeds/feed-filters";
import {
    FeedActionMenuItems,
    FolderActionMenuItems,
} from "../feeds/feed-management";
import { ADD_FEED_SOURCE_OPTIONS } from "../feeds/feed-source-options";
import { useDrawerSwipe } from "./drawer-swipe";
import { jumpShortcut } from "./jump";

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
    scopeButton: (
        feedId: number | null,
        folderId: number | null,
        state?: ArticleState,
    ) => React.ButtonHTMLAttributes<HTMLButtonElement>;
    onAddFeed: () => void;
    onAddSubscription: (sourceType: AddFeedSourceType) => void;
    onNavigate: (view: AppView) => void;
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    onRefresh: () => void;
    onLogout: () => Promise<void>;
}

type SidebarContextMenuState =
    | { kind: "add"; trigger: HTMLButtonElement; left: number; top: number }
    | {
          kind: "feed";
          feed: Feed;
          trigger: HTMLButtonElement;
          left: number;
          top: number;
      }
    | {
          kind: "folder";
          folder: FolderType;
          trigger: HTMLButtonElement;
          left: number;
          top: number;
      };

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
    onLogout,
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
    const onFeedAction = useInterfaceState((state) => state.openFeedManagement);
    const onFolderAction = useInterfaceState(
        (state) => state.openFolderManagement,
    );
    const [contextMenu, setContextMenu] =
        useState<SidebarContextMenuState | null>(null);

    // Let React yield to the reader while mounting large subscription trees.
    const [treeReady, setTreeReady] = useState(currentView !== "reader");
    useEffect(() => {
        startTransition(() => setTreeReady(true));
    }, []);

    const rootFolders = bootstrap.folders.filter(
        (folder) => folder.parentId === null,
    );
    const uncategorized = bootstrap.feeds.filter(
        (feed) => feed.folderId === null,
    );
    const feedDrag = useFeedDrag();
    const { draggedFeed } = feedDrag;
    const hasFeedErrors = bootstrap.feeds.some(
        (feed) => visibleFeedStatus(feed) === "needs_attention",
    );
    const refreshing = bootstrap.feeds.some((feed) => feed.refreshing);
    const selectedFolderPathIds = useMemo(() => {
        const parentIds = new Map(
            bootstrap.folders.map((folder) => [folder.id, folder.parentId]),
        );
        let ancestorId =
            selectedFolderId ??
            bootstrap.feeds.find((feed) => feed.id === selectedFeedId)
                ?.folderId ??
            null;
        const path = new Set<number>();
        while (ancestorId !== null) {
            path.add(ancestorId);
            ancestorId = parentIds.get(ancestorId) ?? null;
        }

        return path;
    }, [bootstrap.folders, bootstrap.feeds, selectedFeedId, selectedFolderId]);

    const closeContextMenu = useCallback(() => {
        contextMenu?.trigger.focus();
        setContextMenu(null);
    }, [contextMenu]);

    const openFeedMenu = useCallback(
        (feed: Feed, trigger: HTMLButtonElement, left: number, top: number) => {
            trigger.focus();
            setContextMenu({ kind: "feed", feed, trigger, left, top });
        },
        [],
    );

    const openFolderMenu = useCallback(
        (
            folder: FolderType,
            trigger: HTMLButtonElement,
            left: number,
            top: number,
        ) => {
            trigger.focus();
            setContextMenu({ kind: "folder", folder, trigger, left, top });
        },
        [],
    );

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
                            <ul className="folder-tree">
                                {rootFolders.map((folder) => (
                                    <SidebarFolder
                                        key={folder.id}
                                        folder={folder}
                                        folders={bootstrap.folders}
                                        feeds={bootstrap.feeds}
                                        selectedFeedId={selectedFeedId}
                                        selectedFolderId={selectedFolderId}
                                        selectedFolderPathIds={
                                            selectedFolderPathIds
                                        }
                                        currentView={currentView}
                                        feedDrag={feedDrag}
                                        scopeButton={scopeButton}
                                        onOpenFeedMenu={openFeedMenu}
                                        onOpenFolderMenu={openFolderMenu}
                                    />
                                ))}
                                {uncategorized.map((feed) => (
                                    <SidebarFeed
                                        key={feed.id}
                                        feed={feed}
                                        selected={
                                            currentView === "reader" &&
                                            selectedFeedId === feed.id
                                        }
                                        feedDrag={feedDrag}
                                        scopeButton={scopeButton}
                                        onOpenMenu={openFeedMenu}
                                    />
                                ))}
                            </ul>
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
                                <button
                                    className="icon-button"
                                    type="button"
                                    aria-label={`Log out ${user.username}`}
                                    title="Log out"
                                    onClick={() => void onLogout()}
                                >
                                    <LogOut aria-hidden="true" size={16} />
                                </button>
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
                        onFeedAction={(feed, action, origin) => {
                            closeContextMenu();
                            onFeedAction(feed, action, origin);
                        }}
                        onFolderAction={(folder, action, origin) => {
                            closeContextMenu();
                            onFolderAction(folder, action, origin);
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

function SidebarContextMenu({
    state,
    onClose,
    onAddSubscription,
    onAddFolder,
    onFeedAction,
    onFolderAction,
}: {
    state: SidebarContextMenuState;
    onAddSubscription: (sourceType: AddFeedSourceType) => void;
    onAddFolder: (origin: AnimationOrigin) => void;
    onClose: () => void;
    onFeedAction: FeedActionHandler<Feed>;
    onFolderAction: FolderActionHandler<FolderType>;
}) {
    return (
        <Menu.Root
            defaultOpen
            modal={false}
            onOpenChange={(open) => {
                if (!open) {
                    onClose();
                }
            }}
        >
            <MenuPopup
                id={state.kind === "add" ? "sidebar-add-menu" : undefined}
                className="sidebar-context-menu context-action-menu"
                aria-label={
                    state.kind === "add"
                        ? "Add subscription or folder"
                        : `${state.kind === "feed" ? state.feed.title : state.folder.name} actions`
                }
                finalFocus={() => state.trigger}
                onFocus={(event) => {
                    if (event.target === event.currentTarget) {
                        event.currentTarget
                            .querySelector<HTMLButtonElement>(
                                "button:not(:disabled)",
                            )
                            ?.focus();
                    }
                }}
                onKeyDown={(event) => {
                    if (event.key === "Tab") {
                        event.preventDefault();
                        onClose();
                    }
                }}
                positioner={{
                    anchor: {
                        getBoundingClientRect: () =>
                            new DOMRect(state.left, state.top, 0, 0),
                    },
                    align: "start",
                    sideOffset: 0,
                }}
                onContextMenu={(event) => event.preventDefault()}
            >
                {state.kind === "add" ? (
                    <>
                        {ADD_FEED_SOURCE_OPTIONS.map(
                            ({ value, label, icon: Icon }) => (
                                <MenuItem
                                    key={value}
                                    onClick={() => onAddSubscription(value)}
                                >
                                    <Icon aria-hidden="true" size={16} />
                                    {label}
                                </MenuItem>
                            ),
                        )}
                        <hr className="context-menu-separator" />
                        <MenuItem
                            onClick={(event) =>
                                onAddFolder(triggerCenter(event.currentTarget))
                            }
                        >
                            <Folder aria-hidden="true" size={16} />
                            New folder
                        </MenuItem>
                    </>
                ) : state.kind === "feed" ? (
                    <FeedActionMenuItems
                        feed={state.feed}
                        onAction={(action, origin) =>
                            onFeedAction(state.feed, action, origin)
                        }
                    />
                ) : (
                    <FolderActionMenuItems
                        onAction={(action, origin) =>
                            onFolderAction(state.folder, action, origin)
                        }
                    />
                )}
            </MenuPopup>
        </Menu.Root>
    );
}

const SidebarFolder = memo(function FolderBranch({
    folder,
    folders,
    feeds,
    selectedFeedId,
    selectedFolderId,
    selectedFolderPathIds,
    currentView,
    feedDrag,
    scopeButton,
    onOpenFeedMenu,
    onOpenFolderMenu,
}: {
    folder: FolderType;
    folders: FolderType[];
    feeds: Feed[];
    selectedFeedId: number | null;
    selectedFolderId: number | null;
    selectedFolderPathIds: Set<number>;
    currentView: AppView;
    feedDrag: FeedDragState;
    scopeButton: SidebarProps["scopeButton"];
    onOpenFeedMenu: (
        feed: Feed,
        trigger: HTMLButtonElement,
        left: number,
        top: number,
    ) => void;
    onOpenFolderMenu: (
        folder: FolderType,
        trigger: HTMLButtonElement,
        left: number,
        top: number,
    ) => void;
}) {
    const revealsSelection = selectedFolderPathIds.has(folder.id);
    const [expanded, setExpanded] = useState(revealsSelection);
    const childFolders = folders.filter(
        (candidate) => candidate.parentId === folder.id,
    );
    const childFeeds = feeds.filter((feed) => feed.folderId === folder.id);
    const hasChildren = childFolders.length > 0 || childFeeds.length > 0;
    const selectedScope =
        selectedFeedId !== null
            ? `feed:${selectedFeedId}`
            : selectedFolderId !== null
              ? `folder:${selectedFolderId}`
              : null;
    const {
        ref: dropRef,
        available: dropAvailable,
        isDropTarget: dropActive,
    } = useFeedDropTarget(folder.id, folder.name, () => setExpanded(true));

    useEffect(() => {
        if (revealsSelection && selectedScope) {
            setExpanded(true);
        }
    }, [revealsSelection, selectedScope]);

    return (
        <li>
            <div
                className={
                    "tree-row" +
                    `${dropAvailable ? " is-feed-drop-available" : ""}` +
                    `${dropActive ? " is-feed-drop-target" : ""}`
                }
            >
                <button
                    className="tree-toggle"
                    type="button"
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${folder.name}`}
                    aria-expanded={expanded}
                    onClick={() => setExpanded((current) => !current)}
                    disabled={!hasChildren}
                >
                    {expanded ? (
                        <ChevronDown aria-hidden="true" size={14} />
                    ) : (
                        <ChevronRight aria-hidden="true" size={14} />
                    )}
                </button>
                <button
                    data-management-folder-id={folder.id}
                    className="nav-item tree-nav-item"
                    aria-current={
                        currentView === "reader" &&
                        selectedFolderId === folder.id &&
                        selectedFeedId === null
                            ? "page"
                            : undefined
                    }
                    type="button"
                    ref={dropRef}
                    {...scopeButton(null, folder.id)}
                    onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenFolderMenu(
                            folder,
                            event.currentTarget,
                            event.clientX,
                            event.clientY,
                        );
                    }}
                    onKeyDown={(event) => {
                        if (
                            event.key !== "ContextMenu" &&
                            !(event.shiftKey && event.key === "F10")
                        ) {
                            return;
                        }
                        event.preventDefault();
                        const bounds =
                            event.currentTarget.getBoundingClientRect();
                        onOpenFolderMenu(
                            folder,
                            event.currentTarget,
                            bounds.left + 24,
                            bounds.bottom - 4,
                        );
                    }}
                    aria-haspopup="menu"
                >
                    <Folder aria-hidden="true" size={15} />
                    <span className="truncate" dir="auto" title={folder.name}>
                        {folder.name}
                    </span>
                    {folder.unreadCount > 0 ? (
                        <UnreadIndicator
                            variant="navigation"
                            count={folder.unreadCount}
                        />
                    ) : null}
                </button>
                <button
                    className="folder-menu-button"
                    type="button"
                    aria-label={`Manage ${folder.name}`}
                    title={`Manage ${folder.name}`}
                    onClick={(event) => {
                        const bounds =
                            event.currentTarget.getBoundingClientRect();
                        onOpenFolderMenu(
                            folder,
                            event.currentTarget,
                            bounds.right,
                            bounds.bottom,
                        );
                    }}
                >
                    <Ellipsis aria-hidden="true" size={15} />
                </button>
            </div>
            {expanded && hasChildren ? (
                <ul className="folder-tree nested-tree">
                    {childFolders.map((child) => (
                        <SidebarFolder
                            key={child.id}
                            folder={child}
                            folders={folders}
                            feeds={feeds}
                            selectedFeedId={selectedFeedId}
                            selectedFolderId={selectedFolderId}
                            selectedFolderPathIds={selectedFolderPathIds}
                            currentView={currentView}
                            feedDrag={feedDrag}
                            scopeButton={scopeButton}
                            onOpenFeedMenu={onOpenFeedMenu}
                            onOpenFolderMenu={onOpenFolderMenu}
                        />
                    ))}
                    {childFeeds.map((feed) => (
                        <SidebarFeed
                            key={feed.id}
                            feed={feed}
                            selected={
                                currentView === "reader" &&
                                selectedFeedId === feed.id
                            }
                            feedDrag={feedDrag}
                            scopeButton={scopeButton}
                            onOpenMenu={onOpenFeedMenu}
                        />
                    ))}
                </ul>
            ) : null}
        </li>
    );
});

const SidebarFeed = memo(function SidebarFeed({
    feed,
    selected,
    feedDrag,
    scopeButton,
    onOpenMenu,
}: {
    feed: Feed;
    selected: boolean;
    feedDrag: FeedDragState;
    scopeButton: SidebarProps["scopeButton"];
    onOpenMenu: (
        feed: Feed,
        trigger: HTMLButtonElement,
        left: number,
        top: number,
    ) => void;
}) {
    const status = visibleFeedStatus(feed);
    const healthLabel = FEED_STATUS_LABELS[status];
    const { ref: dragRef, isDragging: dragging } = useFeedDraggable(feed);
    const moving = feedDrag.movingFeedId === feed.id;

    return (
        <li>
            <div
                className={
                    `feed-tree-row${dragging ? " is-dragging" : ""}` +
                    `${moving ? " is-moving" : ""}`
                }
            >
                <button
                    data-management-feed-id={feed.id}
                    className="nav-item feed-nav-item"
                    aria-current={selected ? "page" : undefined}
                    aria-haspopup="menu"
                    aria-busy={moving || undefined}
                    ref={dragRef}
                    type="button"
                    {...scopeButton(feed.id, null)}
                    onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenMenu(
                            feed,
                            event.currentTarget,
                            event.clientX,
                            event.clientY,
                        );
                    }}
                    onKeyDown={(event) => {
                        if (
                            event.key !== "ContextMenu" &&
                            !(event.shiftKey && event.key === "F10")
                        ) {
                            return;
                        }
                        event.preventDefault();
                        const bounds =
                            event.currentTarget.getBoundingClientRect();
                        onOpenMenu(
                            feed,
                            event.currentTarget,
                            bounds.left + 24,
                            bounds.bottom - 4,
                        );
                    }}
                >
                    <span
                        className={`status-dot ${status}`}
                        role="img"
                        aria-label={`Feed health: ${healthLabel}`}
                        title={
                            feed.lastError ?? feed.deliveryError ?? healthLabel
                        }
                    />
                    <span className="truncate" dir="auto" title={feed.title}>
                        {feed.title}
                    </span>
                    {feed.unreadCount > 0 ? (
                        <UnreadIndicator
                            variant="navigation"
                            count={feed.unreadCount}
                        />
                    ) : null}
                </button>
                <button
                    className="feed-menu-button"
                    type="button"
                    aria-label={`Manage ${feed.title}`}
                    title={`Manage ${feed.title}`}
                    onClick={(event) => {
                        const bounds =
                            event.currentTarget.getBoundingClientRect();
                        onOpenMenu(
                            feed,
                            event.currentTarget,
                            bounds.right,
                            bounds.bottom,
                        );
                    }}
                >
                    <Ellipsis aria-hidden="true" size={15} />
                </button>
            </div>
        </li>
    );
});
