import {
    Folder as FolderIcon,
    FolderPlus,
    MoreHorizontal,
    Plus,
    Rss,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { BootstrapData, Feed } from "../../../shared/types";
import { byFolderName, folderTree } from "../../library/folders";
import { handleTabListKeyDown, PageHeader } from "../../library/page-header";
import type { LibraryMutations } from "../../library/use-library";
import { useInterfaceState } from "../../session/provider";
import { triggerCenter } from "../../ui/motion";
import { formatNumber } from "../../ui/number-format";
import { FeedDragProvider, type FeedDropTarget } from "./feed-drag";
import { FeedFolders } from "./feed-folders";
import { AnchoredPopover } from "./feed-management";
import { defaultFilters, FeedSubscriptions } from "./feed-subscriptions";
import { ExportOpmlLink, ImportOpmlButton } from "./opml";
import "./feeds.css";

type FeedsPageTab = "subscriptions" | "folders";

function FeedTransferMenu({
    mutations,
    showToast,
}: {
    mutations: LibraryMutations;
    showToast: (message: string) => void;
}) {
    return (
        <AnchoredPopover
            label="Import or export feeds"
            triggerClassName="secondary-button feed-transfer-trigger"
            triggerContent={
                <>
                    <MoreHorizontal aria-hidden="true" size={17} />
                    <span>Import / export</span>
                </>
            }
            variant="transfer"
        >
            <ImportOpmlButton
                menuItem
                mutations={mutations}
                showToast={showToast}
            />
            <ExportOpmlLink menuItem />
        </AnchoredPopover>
    );
}

function FeedsPage({
    onMoveFeed,
    bootstrap,
    mutations,
    onAddFeed,
    onRefresh,
    showToast,
}: {
    bootstrap: BootstrapData;
    mutations: LibraryMutations;
    onAddFeed: () => void;
    onRefresh: (feedId: number) => void;
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    showToast: (message: string) => void;
}) {
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const onAddFolder = (trigger: HTMLButtonElement) =>
        setManagementRequest({
            kind: "create-folder",
            origin: triggerCenter(trigger),
        });
    const [filters, setFilters] = useState(defaultFilters);
    const [activeTab, setActiveTab] = useState<FeedsPageTab>("subscriptions");
    const tree = useMemo(
        () =>
            folderTree(
                bootstrap.folders.toSorted(byFolderName),
                bootstrap.feeds,
            ),
        [bootstrap.folders, bootstrap.feeds],
    );
    const [expandedLocations, setExpandedLocations] = useState<
        Set<FeedDropTarget>
    >(() => new Set());
    return (
        <div className="management-page feeds-management-page">
            <PageHeader
                title="Manage feeds"
                actions={
                    activeTab === "subscriptions" ? (
                        <div className="feed-page-actions">
                            <FeedTransferMenu
                                mutations={mutations}
                                showToast={showToast}
                            />
                            <button
                                className="primary-button"
                                type="button"
                                onClick={onAddFeed}
                            >
                                <Plus aria-hidden="true" size={16} />
                                Add feed
                            </button>
                        </div>
                    ) : (
                        <button
                            className="primary-button"
                            type="button"
                            onClick={(event) =>
                                onAddFolder(event.currentTarget)
                            }
                        >
                            <FolderPlus aria-hidden="true" size={16} />
                            Add folder
                        </button>
                    )
                }
            />

            <div className="management-tabs-shell">
                <div
                    className="management-tabs"
                    role="tablist"
                    aria-label="Feed management"
                    onKeyDown={handleTabListKeyDown}
                >
                    <button
                        id="subscriptions-tab"
                        type="button"
                        role="tab"
                        aria-controls="subscriptions-panel"
                        aria-selected={activeTab === "subscriptions"}
                        tabIndex={activeTab === "subscriptions" ? 0 : -1}
                        onClick={() => setActiveTab("subscriptions")}
                    >
                        <Rss aria-hidden="true" size={15} />
                        Subscriptions
                        <span className="management-tab-count">
                            {formatNumber(bootstrap.feeds.length)}
                        </span>
                    </button>
                    <button
                        id="folders-tab"
                        type="button"
                        role="tab"
                        aria-controls="folders-panel"
                        aria-selected={activeTab === "folders"}
                        tabIndex={activeTab === "folders" ? 0 : -1}
                        onClick={() => setActiveTab("folders")}
                    >
                        <FolderIcon aria-hidden="true" size={15} />
                        Folders
                        <span className="management-tab-count">
                            {formatNumber(bootstrap.folders.length)}
                        </span>
                    </button>
                </div>
            </div>

            {activeTab === "subscriptions" ? (
                <FeedSubscriptions
                    feeds={bootstrap.feeds}
                    folderLabel={tree.label}
                    manualRefresh={bootstrap.capabilities.manualRefresh}
                    filters={filters}
                    setFilters={setFilters}
                    onAddFeed={onAddFeed}
                    onRefresh={onRefresh}
                />
            ) : (
                <FeedDragProvider onMoveFeed={onMoveFeed}>
                    <FeedFolders
                        tree={tree}
                        feedCount={bootstrap.feeds.length}
                        expandedLocations={expandedLocations}
                        setExpandedLocations={setExpandedLocations}
                        onAddFolder={onAddFolder}
                    />
                </FeedDragProvider>
            )}
        </div>
    );
}

export default FeedsPage;
