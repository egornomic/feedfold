import {
    Folder as FolderIcon,
    FolderPlus,
    MoreHorizontal,
    Plus,
    Rss,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { BootstrapData } from "../../../shared/types";
import { byFolderName, folderTree } from "../../library/folders";
import {
    handleTabListKeyDown,
    PageHeader,
    useTabbedPage,
} from "../../library/page-header";
import { useInterfaceState, useListFilters } from "../../session/provider";
import { triggerCenter } from "../../ui/motion";
import { formatNumber } from "../../ui/number-format";
import { useFindShortcut } from "../navigation/shortcuts";
import { FeedDragProvider, type FeedDropTarget } from "./feed-drag";
import { defaultFilters } from "./feed-filters";
import { FeedFolders } from "./feed-folders";
import { AnchoredPopover } from "./feed-management";
import { FeedSubscriptions } from "./feed-subscriptions";
import { OpmlActions } from "./opml";
import "./feeds.css";

type FeedsPageTab = "subscriptions" | "folders";

function FeedTransferMenu() {
    return (
        <AnchoredPopover
            label="Import or export feeds"
            triggerClassName="secondary-button feed-transfer-trigger"
            triggerContent={
                <>
                    <MoreHorizontal aria-hidden="true" size={17} />
                    <span>Import or export</span>
                </>
            }
            variant="transfer"
        >
            <OpmlActions menuItem />
        </AnchoredPopover>
    );
}

function FeedsPage({
    bootstrap,
    onAddFeed,
}: {
    bootstrap: BootstrapData;
    onAddFeed: () => void;
}) {
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const onAddFolder = (trigger: HTMLButtonElement) =>
        setManagementRequest({
            kind: "create-folder",
            origin: triggerCenter(trigger),
        });
    const [filters, setFilters] = useListFilters(
        "feeds",
        defaultFilters,
        bootstrap.feeds.length,
    );
    const [activeTab, setActiveTab] = useState<FeedsPageTab>("subscriptions");
    const { page, pageRef } = useTabbedPage(`${activeTab}-tab`);
    const searchRef = useRef<HTMLInputElement>(null);
    const findFeed = useCallback(() => {
        // Mount the input before the next keystroke, even from the Folders tab.
        flushSync(() => setActiveTab("subscriptions"));
        searchRef.current?.focus();
        searchRef.current?.select();
        searchRef.current?.scrollIntoView({ block: "nearest" });
    }, []);
    useFindShortcut(bootstrap.feeds.length ? findFeed : null);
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
        <div ref={pageRef} className="management-page feeds-management-page">
            <PageHeader
                title="Manage feeds"
                actions={
                    activeTab === "subscriptions" ? (
                        <div className="feed-page-actions">
                            <FeedTransferMenu />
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
                    searchRef={searchRef}
                    scrollParent={page}
                    feeds={bootstrap.feeds}
                    folderLabel={tree.label}
                    manualRefresh={bootstrap.capabilities.manualRefresh}
                    filters={filters}
                    setFilters={setFilters}
                    onAddFeed={onAddFeed}
                />
            ) : (
                <FeedDragProvider>
                    <FeedFolders
                        scrollParent={page}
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
