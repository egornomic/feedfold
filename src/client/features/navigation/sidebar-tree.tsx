import { ChevronDown, ChevronRight, Ellipsis, Folder } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { AppView, ReaderScope } from "../../../shared/app-routes";
import { folderPath } from "../../../shared/folder-tree";
import type { ArticleState } from "../../../shared/reading/query";
import type { BootstrapData, Feed } from "../../../shared/types";
import {
    FEED_STATUS_LABELS,
    visibleFeedStatus,
} from "../../library/feed-status";
import { type FolderBranch, folderTree } from "../../library/folders";
import { UnreadIndicator } from "../../library/unread-indicator";
import {
    type FeedDragState,
    useFeedDrag,
    useFeedDraggable,
    useFeedDropTarget,
} from "../feeds/feed-drag";
import { FeedList } from "../feeds/feed-list";
import { itemMenu, type SidebarContextMenuState } from "./sidebar-menu";

export type ScopeButton = (
    target: ReaderScope,
    state?: ArticleState,
) => React.ButtonHTMLAttributes<HTMLButtonElement>;

interface TreeProps {
    scrollParent: HTMLElement | null;
    currentView: AppView;
    selection: ReaderScope;
    selectedFolderPathIds: Set<number>;
    scopeButton: ScopeButton;
    onOpenMenu: (state: SidebarContextMenuState) => void;
}

export function SidebarTree({
    bootstrap,
    ...props
}: Omit<TreeProps, "selectedFolderPathIds"> & { bootstrap: BootstrapData }) {
    const { selection } = props;
    const tree = useMemo(
        () => folderTree(bootstrap.folders, bootstrap.feeds),
        [bootstrap.folders, bootstrap.feeds],
    );
    const selectedFolderPathIds = useMemo(() => {
        const folderId =
            selection.scope === "folder"
                ? selection.scopeId
                : (bootstrap.feeds.find((feed) => feed.id === selection.scopeId)
                      ?.folderId ?? null);
        return new Set(
            folderPath(folderId, bootstrap.folders).map((folder) => folder.id),
        );
    }, [bootstrap.folders, bootstrap.feeds, selection]);

    return (
        <ul className="folder-tree">
            <TreeItems
                {...props}
                selectedFolderPathIds={selectedFolderPathIds}
                canMove={tree.roots.length > 0}
                folders={tree.roots}
                feeds={tree.topLevel.feeds}
            />
        </ul>
    );
}

function TreeItems({
    folders,
    feeds,
    canMove = true,
    ...props
}: TreeProps & { folders: FolderBranch[]; feeds: Feed[]; canMove?: boolean }) {
    const feedDrag = useFeedDrag();
    const FeedRow = canMove ? DraggableSidebarFeed : SidebarFeed;
    return (
        <>
            {folders.map((branch) => (
                <SidebarFolder
                    key={branch.folder.id}
                    branch={branch}
                    {...props}
                />
            ))}
            <FeedList
                variant="branch"
                feeds={feeds}
                scrollParent={props.scrollParent}
            >
                {(feed) => (
                    <FeedRow
                        feed={feed}
                        selected={
                            props.currentView === "reader" &&
                            props.selection.scope === "feed" &&
                            props.selection.scopeId === feed.id
                        }
                        feedDrag={feedDrag}
                        scopeButton={props.scopeButton}
                        onOpenMenu={props.onOpenMenu}
                    />
                )}
            </FeedList>
        </>
    );
}

const SidebarFolder = memo(function SidebarFolder({
    branch,
    ...props
}: TreeProps & { branch: FolderBranch }) {
    const {
        selection,
        selectedFolderPathIds,
        scopeButton,
        currentView,
        onOpenMenu,
    } = props;
    const { folder, children: childFolders, feeds: childFeeds } = branch;
    const menu = itemMenu({ kind: "folder", folder }, onOpenMenu);
    const revealsSelection = selectedFolderPathIds.has(folder.id);
    const [expanded, setExpanded] = useState(revealsSelection);
    const hasChildren = childFolders.length > 0 || childFeeds.length > 0;
    const selectedScope =
        selection.scope === "all"
            ? null
            : `${selection.scope}:${selection.scopeId}`;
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
                        selection.scope === "folder" &&
                        selection.scopeId === folder.id
                            ? "page"
                            : undefined
                    }
                    type="button"
                    ref={dropRef}
                    {...scopeButton({ scope: "folder", scopeId: folder.id })}
                    {...menu.trigger}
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
                    onClick={menu.onClick}
                >
                    <Ellipsis aria-hidden="true" size={15} />
                </button>
            </div>
            {expanded && hasChildren ? (
                <ul className="folder-tree nested-tree">
                    <TreeItems
                        {...props}
                        folders={childFolders}
                        feeds={childFeeds}
                    />
                </ul>
            ) : null}
        </li>
    );
});

interface SidebarFeedProps {
    feed: Feed;
    selected: boolean;
    feedDrag: FeedDragState;
    scopeButton: ScopeButton;
    onOpenMenu: TreeProps["onOpenMenu"];
}

const DraggableSidebarFeed = memo(function DraggableSidebarFeed(
    props: SidebarFeedProps,
) {
    const { ref, isDragging } = useFeedDraggable(props.feed);
    return <SidebarFeed {...props} dragRef={ref} dragging={isDragging} />;
});

const SidebarFeed = memo(function SidebarFeed({
    feed,
    selected,
    feedDrag,
    scopeButton,
    onOpenMenu,
    dragRef,
    dragging,
}: SidebarFeedProps & {
    dragRef?: React.Ref<HTMLButtonElement>;
    dragging?: boolean;
}) {
    const menu = itemMenu({ kind: "feed", feed }, onOpenMenu);
    const status = visibleFeedStatus(feed);
    const healthLabel = FEED_STATUS_LABELS[status];
    const moving = feedDrag.movingFeedId === feed.id;

    return (
        <div
            className={
                `feed-tree-row${dragging ? " is-dragging" : ""}` +
                `${moving ? " is-moving" : ""}`
            }
        >
            <button
                data-management-feed-id={feed.id}
                className={`nav-item feed-nav-item${dragRef ? " is-draggable" : ""}`}
                aria-current={selected ? "page" : undefined}
                aria-haspopup="menu"
                aria-busy={moving || undefined}
                ref={dragRef}
                type="button"
                {...scopeButton({ scope: "feed", scopeId: feed.id })}
                {...menu.trigger}
            >
                <span
                    className={`status-dot ${status}`}
                    role="img"
                    aria-label={`Feed health: ${healthLabel}`}
                    title={feed.lastError ?? feed.deliveryError ?? healthLabel}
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
                onClick={menu.onClick}
            >
                <Ellipsis aria-hidden="true" size={15} />
            </button>
        </div>
    );
});
