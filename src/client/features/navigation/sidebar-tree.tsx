import { ChevronDown, ChevronRight, Ellipsis, Folder } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { AppView } from "../../../shared/app-routes";
import type { ArticleState } from "../../../shared/article-query";
import { folderPath } from "../../../shared/folder-tree";
import type { BootstrapData, Feed } from "../../../shared/types";
import { type FolderBranch, folderTree } from "../../library/folders";
import { UnreadIndicator } from "../../library/unread-indicator";
import {
    type FeedDragState,
    useFeedDrag,
    useFeedDraggable,
    useFeedDropTarget,
} from "../feeds/feed-drag";
import { FEED_STATUS_LABELS, visibleFeedStatus } from "../feeds/feed-filters";

import { itemMenu, type SidebarContextMenuState } from "./sidebar-menu";

export type ScopeButton = (
    feedId: number | null,
    folderId: number | null,
    state?: ArticleState,
) => React.ButtonHTMLAttributes<HTMLButtonElement>;

interface TreeProps {
    currentView: AppView;
    selectedFeedId: number | null;
    selectedFolderId: number | null;
    selectedFolderPathIds: Set<number>;
    scopeButton: ScopeButton;
    onOpenMenu: (state: SidebarContextMenuState) => void;
}

export function SidebarTree({
    bootstrap,
    ...props
}: Omit<TreeProps, "selectedFolderPathIds"> & { bootstrap: BootstrapData }) {
    const { selectedFeedId, selectedFolderId } = props;
    const tree = useMemo(
        () => folderTree(bootstrap.folders, bootstrap.feeds),
        [bootstrap.folders, bootstrap.feeds],
    );
    const selectedFolderPathIds = useMemo(() => {
        const folderId =
            selectedFolderId ??
            bootstrap.feeds.find((feed) => feed.id === selectedFeedId)
                ?.folderId ??
            null;
        return new Set(
            folderPath(folderId, bootstrap.folders).map((folder) => folder.id),
        );
    }, [bootstrap.folders, bootstrap.feeds, selectedFeedId, selectedFolderId]);

    return (
        <ul className="folder-tree">
            <TreeItems
                {...props}
                selectedFolderPathIds={selectedFolderPathIds}
                folders={tree.roots}
                feeds={tree.topLevel.feeds}
            />
        </ul>
    );
}

function TreeItems({
    folders,
    feeds,
    ...props
}: TreeProps & { folders: FolderBranch[]; feeds: Feed[] }) {
    const feedDrag = useFeedDrag();
    return (
        <>
            {folders.map((branch) => (
                <SidebarFolder
                    key={branch.folder.id}
                    branch={branch}
                    {...props}
                />
            ))}
            {feeds.map((feed) => (
                <SidebarFeed
                    key={feed.id}
                    feed={feed}
                    selected={
                        props.currentView === "reader" &&
                        props.selectedFeedId === feed.id
                    }
                    feedDrag={feedDrag}
                    scopeButton={props.scopeButton}
                    onOpenMenu={props.onOpenMenu}
                />
            ))}
        </>
    );
}

const SidebarFolder = memo(function SidebarFolder({
    branch,
    ...props
}: TreeProps & { branch: FolderBranch }) {
    const {
        selectedFeedId,
        selectedFolderId,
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
    scopeButton: ScopeButton;
    onOpenMenu: TreeProps["onOpenMenu"];
}) {
    const menu = itemMenu({ kind: "feed", feed }, onOpenMenu);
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
                    {...menu.trigger}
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
                    onClick={menu.onClick}
                >
                    <Ellipsis aria-hidden="true" size={15} />
                </button>
            </div>
        </li>
    );
});
