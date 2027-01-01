import {
    ChevronDown,
    ChevronRight,
    Folder as FolderIcon,
    FolderPlus,
    GripVertical,
    MoreHorizontal,
    Rss,
} from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import type { Feed, Folder } from "../../../shared/types";
import { visibleFeedStatus } from "../../library/feed-status";
import type { FolderBranch, folderTree } from "../../library/folders";
import { orderingLabels } from "../../library/ordering-options";
import { useInterfaceState } from "../../session/provider";
import { triggerCenter } from "../../ui/motion";
import { formatNumber } from "../../ui/number-format";
import {
    type FeedDragState,
    type FeedDropTarget,
    feedDropTarget,
    useFeedDrag,
    useFeedDraggable,
    useFeedDropTarget,
} from "./feed-drag";
import { FeedSourceIcon } from "./feed-favicon";
import { feedHost } from "./feed-format";
import { FeedList } from "./feed-list";
import {
    AnchoredPopover,
    FeedActionMenuItems,
    FolderActionMenuItems,
} from "./feed-management";

export function FeedFolders({
    scrollParent,
    tree,
    feedCount,
    expandedLocations,
    setExpandedLocations,
    onAddFolder,
}: {
    scrollParent: HTMLElement | null;
    tree: ReturnType<typeof folderTree>;
    feedCount: number;
    expandedLocations: ReadonlySet<FeedDropTarget>;
    setExpandedLocations: Dispatch<SetStateAction<Set<FeedDropTarget>>>;
    onAddFolder: (button: HTMLButtonElement) => void;
}) {
    const feedDrag = useFeedDrag();
    const toggleLocation = (target: FeedDropTarget) => {
        setExpandedLocations((current) => {
            const next = new Set(current);
            if (next.has(target)) {
                next.delete(target);
            } else {
                next.add(target);
            }
            return next;
        });
    };

    const revealLocation = (target: FeedDropTarget) => {
        setExpandedLocations((current) => {
            if (current.has(target)) {
                return current;
            }
            const next = new Set(current);
            next.add(target);
            return next;
        });
    };

    return (
        <section
            id="folders-panel"
            role="tabpanel"
            aria-labelledby="folders-tab"
            className="management-section management-tab-panel folder-management-section"
        >
            <div className="folder-section-heading">
                <div>
                    <h2 id="folders-heading">Folder structure</h2>
                    {tree.paths.size > 0 && feedCount > 0 && (
                        <p>
                            Expand folders to see feeds, then drag a feed onto
                            another folder.
                        </p>
                    )}
                </div>
                <span>
                    {formatNumber(tree.paths.size)}{" "}
                    {tree.paths.size === 1 ? "folder" : "folders"}
                    {` · ${formatNumber(feedCount)} ` +
                        `${feedCount === 1 ? "feed" : "feeds"}`}
                </span>
            </div>
            {tree.paths.size === 0 ? (
                <div className="section-empty">
                    <FolderIcon aria-hidden="true" size={22} />
                    <h3>No folders yet</h3>
                    <p>
                        Create a folder to group feeds. Until then, feeds remain
                        at the top level.
                    </p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={(event) => onAddFolder(event.currentTarget)}
                    >
                        <FolderPlus aria-hidden="true" size={16} />
                        Add folder
                    </button>
                </div>
            ) : (
                <ul
                    className={
                        "folder-management-list" +
                        `${feedDrag.draggedFeed ? " is-dragging-feed" : ""}`
                    }
                    aria-label="Folders and feeds"
                >
                    {[tree.topLevel, ...tree.roots].map((branch) => (
                        <FolderRow
                            key={branch.folder?.id ?? "top"}
                            scrollParent={scrollParent}
                            branch={branch}
                            expandedLocations={expandedLocations}
                            feedDrag={feedDrag}
                            onToggle={toggleLocation}
                            onReveal={revealLocation}
                        />
                    ))}
                </ul>
            )}
        </section>
    );
}
function FolderFeedRow({
    feed,
    feedDrag,
}: {
    feed: Feed;
    feedDrag: FeedDragState;
}) {
    const status = visibleFeedStatus(feed);
    const sourceUrl = feed.siteUrl ?? feed.feedUrl;
    const open = useInterfaceState((state) => state.setManagementRequest);
    const { ref: dragRef, isDragging: dragging } = useFeedDraggable(feed);
    const moving = feedDrag.movingFeedId === feed.id;

    return (
        <div
            className={
                `folder-feed-row${dragging ? " is-dragging" : ""}` +
                `${moving ? " is-moving" : ""}`
            }
            data-feed-status={status}
            aria-busy={moving || undefined}
        >
            <button
                className="folder-feed-drag-region"
                type="button"
                aria-label={`Move ${feed.title} to another folder`}
                ref={dragRef}
                title={`Drag ${feed.title} to another folder`}
                onClick={(event) =>
                    open({
                        kind: "move-feed",
                        feedId: feed.id,
                        origin: triggerCenter(event.currentTarget),
                    })
                }
            >
                <GripVertical
                    className="folder-feed-grip"
                    aria-hidden="true"
                    size={15}
                />
                <FeedSourceIcon
                    feed={feed}
                    sourceUrl={sourceUrl}
                    status={status}
                />
                <span className="folder-feed-copy">
                    <strong dir="auto" title={feed.title}>
                        {feed.title}
                    </strong>
                    <small>{feedHost(sourceUrl)}</small>
                </span>
            </button>
            <AnchoredPopover
                label={`${feed.title} actions`}
                triggerClassName="feed-actions-trigger"
                triggerContent={<MoreHorizontal aria-hidden="true" size={17} />}
                variant="actions"
                managementTarget={{ kind: "feed", id: feed.id }}
            >
                <FeedActionMenuItems
                    feedId={feed.id}
                    sourceKind={feed.sourceKind}
                />
            </AnchoredPopover>
        </div>
    );
}

function FolderRow({
    scrollParent,
    branch,
    expandedLocations,
    feedDrag,
    onToggle,
    onReveal,
}: {
    scrollParent: HTMLElement | null;
    branch: FolderBranch<Folder | null>;
    expandedLocations: ReadonlySet<FeedDropTarget>;
    feedDrag: FeedDragState;
    onToggle: (target: FeedDropTarget) => void;
    onReveal: (target: FeedDropTarget) => void;
}) {
    const {
        folder,
        children: childFolders,
        feeds: childFeeds,
        path,
        feedCount,
    } = branch;
    const folderId = folder?.id ?? null;
    const target = feedDropTarget(folderId);
    const topLevel = folder === null;
    const hasChildren = childFolders.length > 0 || childFeeds.length > 0;
    const expanded = expandedLocations.has(target);
    const {
        ref: dropRef,
        available: dropAvailable,
        isDropTarget: dropActive,
    } = useFeedDropTarget(folderId, path, () => onReveal(target));
    const branchId = `folder-branch-${target}`;

    return (
        <li className="folder-tree-branch">
            <fieldset
                className={
                    `folder-management-row${topLevel ? " is-top-level" : ""}` +
                    `${dropAvailable ? " is-feed-drop-available" : ""}` +
                    `${dropActive ? " is-feed-drop-target" : ""}`
                }
                aria-label={`${path} folder`}
                ref={dropRef}
            >
                <button
                    className="folder-disclosure"
                    type="button"
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${path}`}
                    aria-expanded={hasChildren ? expanded : undefined}
                    aria-controls={hasChildren ? branchId : undefined}
                    disabled={!hasChildren}
                    onClick={() => onToggle(target)}
                >
                    {expanded ? (
                        <ChevronDown aria-hidden="true" size={15} />
                    ) : (
                        <ChevronRight aria-hidden="true" size={15} />
                    )}
                </button>
                <div className="folder-row-identity" title={path}>
                    {topLevel ? (
                        <Rss aria-hidden="true" size={16} />
                    ) : (
                        <FolderIcon aria-hidden="true" size={16} />
                    )}
                    <span>
                        <strong>{folder?.name ?? "Top level"}</strong>
                        <small>
                            {formatNumber(feedCount)}{" "}
                            {feedCount === 1 ? "feed" : "feeds"}
                            {!folder && " · No folder"}
                            {folder?.ordering &&
                                ` · ${orderingLabels[folder.ordering]}`}
                            {folder?.sortDirection === "oldest" &&
                                " · Oldest first"}
                            {folder?.sortDirection === "newest" &&
                                " · Newest first"}
                        </small>
                    </span>
                </div>
                {folder ? (
                    <AnchoredPopover
                        label={`${path} actions`}
                        triggerClassName="folder-actions-trigger"
                        triggerContent={
                            <MoreHorizontal aria-hidden="true" size={17} />
                        }
                        variant="actions"
                        managementTarget={{ kind: "folder", id: folder.id }}
                    >
                        <FolderActionMenuItems folderId={folder.id} />
                    </AnchoredPopover>
                ) : (
                    <span
                        className="folder-row-action-space"
                        aria-hidden="true"
                    />
                )}
            </fieldset>
            {expanded && hasChildren ? (
                <ul id={branchId} className="folder-management-children">
                    {childFolders.map((childFolder) => (
                        <FolderRow
                            key={childFolder.folder.id}
                            scrollParent={scrollParent}
                            branch={childFolder}
                            expandedLocations={expandedLocations}
                            feedDrag={feedDrag}
                            onToggle={onToggle}
                            onReveal={onReveal}
                        />
                    ))}
                    <FeedList
                        variant="branch"
                        feeds={childFeeds}
                        scrollParent={scrollParent}
                    >
                        {(feed) => (
                            <FolderFeedRow feed={feed} feedDrag={feedDrag} />
                        )}
                    </FeedList>
                </ul>
            ) : null}
        </li>
    );
}
