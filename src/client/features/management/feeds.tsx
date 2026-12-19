import {
    AlertTriangle,
    ChevronDown,
    ChevronRight,
    Folder as FolderIcon,
    FolderPlus,
    GripVertical,
    ListFilter,
    LoaderCircle,
    MoreHorizontal,
    Plus,
    RefreshCw,
    Rss,
    Search,
    X,
} from "lucide-react";
import { type ComponentProps, memo, type ReactNode, useState } from "react";
import type { BootstrapData, Feed, Folder } from "../../../shared/types";
import { useInterfaceState } from "../../app/session-state";
import { DropdownSelect } from "../../ui/dropdown";
import { Menu, MenuPopup } from "../../ui/menu";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";
import { formatNumber } from "../../ui/number-format";
import {
    FeedDragProvider,
    type FeedDragState,
    type FeedDropTarget,
    feedDropTarget,
    useFeedDrag,
    useFeedDraggable,
    useFeedDropTarget,
} from "../feeds/feed-drag";
import {
    FEED_STATUS_LABELS,
    type FeedStatusFilter,
    type FeedTypeFilter,
    filterFeeds,
    type VisibleFeedStatus,
    visibleFeedStatus,
} from "../feeds/feed-filters";
import { feedHost } from "../feeds/feed-format";
import {
    type FeedActionHandler,
    FeedActionMenuItems,
    type FeedManagementAction,
    type FolderActionHandler,
    FolderActionMenuItems,
} from "../feeds/feed-management";
import {
    folderBranchFeedCount,
    folderHierarchy,
    folderPathLabel,
} from "../feeds/folder-hierarchy";
import { orderingLabels } from "../reader/ordering-options";
import type { ReaderDataMutations } from "../reader/reader-data";
import {
    ExportOpmlLink,
    formatDate,
    formatRefreshInterval,
    formatRelativeDate,
    handleTabListKeyDown,
    ImportOpmlButton,
    PageHeader,
} from "./shared";
import "./feeds.css";

type FeedsPageTab = "subscriptions" | "folders";

const feedTitleSegmenter = new Intl.Segmenter(undefined, {
    granularity: "grapheme",
});

function AnchoredPopover({
    label,
    triggerClassName,
    triggerContent,
    variant,
    managementTarget,
    children,
}: {
    label: string;
    triggerClassName: string;
    triggerContent: ReactNode;
    variant: "actions" | "transfer";
    managementTarget?: { kind: "feed" | "folder"; id: number };
    children: ReactNode;
}) {
    return (
        <Menu.Root modal={false}>
            <Menu.Trigger
                className={triggerClassName}
                aria-label={label}
                data-management-feed-id={
                    managementTarget?.kind === "feed"
                        ? managementTarget.id
                        : undefined
                }
                data-management-folder-id={
                    managementTarget?.kind === "folder"
                        ? managementTarget.id
                        : undefined
                }
            >
                {triggerContent}
            </Menu.Trigger>
            <MenuPopup
                className={
                    "management-actions-popover dropdown-menu-surface" +
                    `${variant === "actions" ? " context-action-menu" : " feed-transfer-popover"}`
                }
                aria-label={label}
                keepMounted={variant === "transfer"}
            >
                {children}
            </MenuPopup>
        </Menu.Root>
    );
}

function FeedTransferMenu({
    mutations,
    showToast,
}: {
    mutations: ReaderDataMutations;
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

function FeedsPage(props: ComponentProps<typeof FeedsPageContent>) {
    return (
        <FeedDragProvider onMoveFeed={props.onMoveFeed}>
            <FeedsPageContent {...props} />
        </FeedDragProvider>
    );
}

function FeedsPageContent({
    bootstrap,
    mutations,
    onAddFeed,
    onRefresh,
    showToast,
}: {
    bootstrap: BootstrapData;
    mutations: ReaderDataMutations;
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
    const onFeedAction = useInterfaceState((state) => state.openFeedManagement);
    const onFolderAction = useInterfaceState(
        (state) => state.openFolderManagement,
    );
    const [subscriptionMenu] = useState(Menu.createHandle<Feed>);
    const [activeTab, setActiveTab] = useState<FeedsPageTab>("subscriptions");
    const [searchQuery, setSearchQuery] = useState("");
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [feedTypeFilter, setFeedTypeFilter] = useState<FeedTypeFilter>("all");
    const [feedStatusFilter, setFeedStatusFilter] =
        useState<FeedStatusFilter>("all");
    const filteredFeeds = new Set(
        filterFeeds(bootstrap.feeds, bootstrap.folders, {
            query: searchQuery,
            type: feedTypeFilter,
            status: feedStatusFilter,
        }),
    );
    const filtersActive =
        searchQuery.trim() !== "" ||
        feedTypeFilter !== "all" ||
        feedStatusFilter !== "all";
    const activeFilterCount =
        Number(feedTypeFilter !== "all") + Number(feedStatusFilter !== "all");
    const publishedFeedCount = bootstrap.feeds.filter(
        (feed) => feed.sourceKind === "published",
    ).length;
    const webFeedCount = bootstrap.feeds.length - publishedFeedCount;
    const orderedFolders = folderHierarchy(bootstrap.folders);
    const rootFolders = orderedFolders
        .filter(({ depth }) => depth === 0)
        .map(({ folder }) => folder);
    const feedDrag = useFeedDrag();
    const [expandedLocations, setExpandedLocations] = useState<
        Set<FeedDropTarget>
    >(() => new Set());
    const statusCounts: Record<VisibleFeedStatus, number> = {
        healthy: 0,
        needs_attention: 0,
        paused: 0,
        refreshing: 0,
    };
    for (const feed of bootstrap.feeds) {
        statusCounts[visibleFeedStatus(feed)] += 1;
    }

    const selectTab = (tab: FeedsPageTab) => {
        if (tab === activeTab) {
            return;
        }
        setFiltersOpen(false);
        setActiveTab(tab);
    };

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
                        onClick={() => selectTab("subscriptions")}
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
                        onClick={() => selectTab("folders")}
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
                <div
                    id="subscriptions-panel"
                    role="tabpanel"
                    aria-labelledby="subscriptions-tab"
                    className="management-tab-panel"
                >
                    <section
                        className="management-section feed-management-section"
                        aria-labelledby="subscriptions-heading"
                    >
                        <h2 id="subscriptions-heading" className="sr-only">
                            Subscriptions
                        </h2>

                        {bootstrap.feeds.length > 0 ? (
                            <div className="feed-tools">
                                <label className="feed-search-field">
                                    <Search aria-hidden="true" size={16} />
                                    <span className="sr-only">
                                        Search feeds or folders
                                    </span>
                                    <input
                                        type="search"
                                        value={searchQuery}
                                        placeholder="Search feeds or folders"
                                        onChange={(event) =>
                                            setSearchQuery(event.target.value)
                                        }
                                    />
                                </label>
                                <button
                                    className={`secondary-button feed-filter-toggle${
                                        activeFilterCount > 0
                                            ? " has-active-filters"
                                            : ""
                                    }`}
                                    type="button"
                                    aria-expanded={filtersOpen}
                                    aria-controls="feed-filter-panel"
                                    onClick={() =>
                                        setFiltersOpen((current) => !current)
                                    }
                                >
                                    <ListFilter aria-hidden="true" size={16} />
                                    Filters
                                    {activeFilterCount > 0 ? (
                                        <span className="filter-count">
                                            {activeFilterCount}
                                        </span>
                                    ) : null}
                                </button>
                                <fieldset
                                    id="feed-filter-panel"
                                    className="feed-filter-panel"
                                    data-open={filtersOpen || undefined}
                                >
                                    <legend className="sr-only">
                                        Filter subscriptions
                                    </legend>
                                    <div className="feed-filter-field">
                                        <span>Type</span>
                                        <DropdownSelect
                                            ariaLabel="Feed type"
                                            value={feedTypeFilter}
                                            options={[
                                                {
                                                    value: "all",
                                                    label:
                                                        "All types (" +
                                                        `${formatNumber(bootstrap.feeds.length)}` +
                                                        ")",
                                                },
                                                {
                                                    value: "published",
                                                    label:
                                                        "Published (" +
                                                        `${formatNumber(publishedFeedCount)}` +
                                                        ")",
                                                },
                                                {
                                                    value: "web",
                                                    label: `Web (${formatNumber(webFeedCount)})`,
                                                },
                                            ]}
                                            onChange={(value) =>
                                                setFeedTypeFilter(
                                                    value as FeedTypeFilter,
                                                )
                                            }
                                        />
                                    </div>
                                    <div className="feed-filter-field">
                                        <span>Status</span>
                                        <DropdownSelect
                                            ariaLabel="Feed status"
                                            value={feedStatusFilter}
                                            options={[
                                                {
                                                    value: "all",
                                                    label:
                                                        "All statuses (" +
                                                        `${formatNumber(bootstrap.feeds.length)}` +
                                                        ")",
                                                },
                                                ...Object.entries(
                                                    FEED_STATUS_LABELS,
                                                ).map(([status, label]) => ({
                                                    value: status,
                                                    label: `${label} (${formatNumber(
                                                        statusCounts[
                                                            status as VisibleFeedStatus
                                                        ],
                                                    )})`,
                                                })),
                                            ]}
                                            onChange={(value) =>
                                                setFeedStatusFilter(
                                                    value as FeedStatusFilter,
                                                )
                                            }
                                        />
                                    </div>
                                    {feedTypeFilter !== "all" ||
                                    feedStatusFilter !== "all" ? (
                                        <button
                                            className="quiet-button feed-filter-clear"
                                            type="button"
                                            onClick={() => {
                                                setFeedTypeFilter("all");
                                                setFeedStatusFilter("all");
                                            }}
                                        >
                                            <X aria-hidden="true" size={14} />
                                            Clear
                                        </button>
                                    ) : null}
                                </fieldset>
                                <p
                                    className="feed-result-count"
                                    aria-live="polite"
                                >
                                    {filtersActive ? (
                                        <>
                                            <strong>
                                                {formatNumber(
                                                    filteredFeeds.size,
                                                )}
                                            </strong>{" "}
                                            of{" "}
                                            {formatNumber(
                                                bootstrap.feeds.length,
                                            )}
                                        </>
                                    ) : (
                                        <>
                                            <strong>
                                                {formatNumber(
                                                    bootstrap.feeds.length,
                                                )}
                                            </strong>{" "}
                                            {bootstrap.feeds.length === 1
                                                ? "feed"
                                                : "feeds"}
                                        </>
                                    )}
                                </p>
                            </div>
                        ) : null}

                        {bootstrap.feeds.length === 0 ? (
                            <div className="section-empty">
                                <Rss aria-hidden="true" size={22} />
                                <h3>No feeds yet</h3>
                                <p>
                                    Add a website or feed URL, or import
                                    subscriptions from an OPML file.
                                </p>
                                <button
                                    className="primary-button"
                                    type="button"
                                    onClick={onAddFeed}
                                >
                                    <Plus aria-hidden="true" size={16} />
                                    Add your first feed
                                </button>
                            </div>
                        ) : filteredFeeds.size === 0 ? (
                            <div className="section-empty filtered-empty">
                                <ListFilter aria-hidden="true" size={22} />
                                <h3>No matching feeds</h3>
                                <p>
                                    Try another search or reset the current
                                    filters.
                                </p>
                                <button
                                    className="secondary-button"
                                    type="button"
                                    onClick={() => {
                                        setSearchQuery("");
                                        setFeedTypeFilter("all");
                                        setFeedStatusFilter("all");
                                    }}
                                >
                                    Reset view
                                </button>
                            </div>
                        ) : null}
                        {bootstrap.feeds.length > 0 && (
                            <div
                                className="feed-management-list"
                                hidden={!filteredFeeds.size}
                            >
                                <div
                                    className="feed-management-list-header"
                                    aria-hidden="true"
                                >
                                    <span>Feed</span>
                                    <span>Folder</span>
                                    <span>Status</span>
                                    <span>Update</span>
                                    <span>Last Post</span>
                                    <span />
                                </div>
                                <ul
                                    className="feed-management-rows"
                                    aria-label="Subscriptions"
                                >
                                    {bootstrap.feeds.map((feed) => (
                                        <li
                                            key={feed.id}
                                            className="feed-management-row"
                                            data-feed-status={visibleFeedStatus(
                                                feed,
                                            )}
                                            hidden={!filteredFeeds.has(feed)}
                                        >
                                            <FeedRowContent
                                                feed={feed}
                                                folders={bootstrap.folders}
                                                manualRefreshEnabled={
                                                    bootstrap.capabilities
                                                        .manualRefresh
                                                }
                                                onRefresh={onRefresh}
                                                onAction={onFeedAction}
                                                menu={subscriptionMenu}
                                            />
                                        </li>
                                    ))}
                                </ul>
                                <Menu.Root
                                    handle={subscriptionMenu}
                                    modal={false}
                                >
                                    {({ payload: feed }) =>
                                        feed && (
                                            <MenuPopup
                                                className="management-actions-popover dropdown-menu-surface context-action-menu"
                                                aria-label={`${feed.title} actions`}
                                            >
                                                <FeedActionMenuItems
                                                    feed={feed}
                                                    onAction={(
                                                        action,
                                                        origin,
                                                    ) =>
                                                        onFeedAction(
                                                            feed,
                                                            action,
                                                            origin,
                                                        )
                                                    }
                                                />
                                            </MenuPopup>
                                        )
                                    }
                                </Menu.Root>
                            </div>
                        )}
                    </section>
                </div>
            ) : (
                <section
                    id="folders-panel"
                    role="tabpanel"
                    aria-labelledby="folders-tab"
                    className="management-section management-tab-panel folder-management-section"
                >
                    <div className="folder-section-heading">
                        <div>
                            <h2 id="folders-heading">Folder structure</h2>
                            <p>
                                Expand folders to see feeds, then drag a feed
                                onto another folder.
                            </p>
                        </div>
                        <span>
                            {formatNumber(bootstrap.folders.length)}{" "}
                            {bootstrap.folders.length === 1
                                ? "folder"
                                : "folders"}
                            {` · ${formatNumber(bootstrap.feeds.length)} ` +
                                `${bootstrap.feeds.length === 1 ? "feed" : "feeds"}`}
                        </span>
                    </div>
                    {bootstrap.folders.length === 0 &&
                    bootstrap.feeds.length === 0 ? (
                        <div className="section-empty">
                            <FolderIcon aria-hidden="true" size={22} />
                            <h3>No folders yet</h3>
                            <p>
                                Create a folder to group feeds. Until then,
                                feeds remain at the top level.
                            </p>
                            <button
                                className="secondary-button"
                                type="button"
                                onClick={(event) =>
                                    onAddFolder(event.currentTarget)
                                }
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
                            <FolderBranch
                                folder={null}
                                folders={bootstrap.folders}
                                feeds={bootstrap.feeds}
                                expandedLocations={expandedLocations}
                                feedDrag={feedDrag}
                                onToggle={toggleLocation}
                                onReveal={revealLocation}
                                onFeedAction={onFeedAction}
                                onFolderAction={onFolderAction}
                            />
                            {rootFolders.map((folder) => (
                                <FolderBranch
                                    key={folder.id}
                                    folder={folder}
                                    folders={bootstrap.folders}
                                    feeds={bootstrap.feeds}
                                    expandedLocations={expandedLocations}
                                    feedDrag={feedDrag}
                                    onToggle={toggleLocation}
                                    onReveal={revealLocation}
                                    onFeedAction={onFeedAction}
                                    onFolderAction={onFolderAction}
                                />
                            ))}
                        </ul>
                    )}
                </section>
            )}
        </div>
    );
}

function feedStatusLabel(feed: Feed, status: VisibleFeedStatus): string {
    if (status !== "needs_attention") {
        return FEED_STATUS_LABELS[status];
    }
    if (feed.lastErrorKind === "selection_broken") {
        return "Page changed";
    }
    if (feed.lastErrorKind === "javascript_timeout") {
        return "JavaScript timed out";
    }
    if (feed.lastErrorKind === "inaccessible") {
        return "Page inaccessible";
    }
    if (feed.lastErrorKind === "access_blocked") {
        return "Access blocked";
    }
    if (feed.lastErrorKind === "unsupported_content") {
        return "Unsupported page";
    }
    if (feed.lastErrorKind === "timeout") {
        return "Loading timed out";
    }
    if (feed.deliveryError && !feed.lastErrorKind) {
        return "Delivery blocked";
    }
    if (feed.lastHttpStatus) {
        return `HTTP ${feed.lastHttpStatus}`;
    }
    return "Refresh failed";
}

function FeedSourceIcon({
    feed,
    sourceUrl,
    status,
}: {
    feed: Feed;
    sourceUrl: string;
    status?: VisibleFeedStatus;
}) {
    const faviconUrl = new URL("/favicon.ico", sourceUrl).toString();
    const [failedFavicon, setFailedFavicon] = useState<string | null>(null);
    const firstGrapheme = feedTitleSegmenter
        .segment(feed.title.trim())
        [Symbol.iterator]()
        .next().value?.segment;
    const fallbackLabel = firstGrapheme?.toLocaleUpperCase() ?? "•";

    return (
        <span className="feed-source-icon">
            <span className="feed-source-icon-visual" aria-hidden="true">
                <span className="feed-source-icon-fallback">
                    {fallbackLabel}
                </span>
                {failedFavicon !== faviconUrl ? (
                    <img
                        className="feed-source-favicon"
                        src={faviconUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => setFailedFavicon(faviconUrl)}
                    />
                ) : null}
            </span>
            {status && status !== "healthy" ? (
                <span
                    className="feed-health-dot"
                    data-status={status}
                    role="img"
                    aria-label={feedStatusLabel(feed, status)}
                />
            ) : null}
        </span>
    );
}

const FeedRowContent = memo(function FeedRowContent({
    feed,
    folders,
    manualRefreshEnabled,
    onRefresh,
    onAction,
    menu,
}: {
    feed: Feed;
    folders: Folder[];
    manualRefreshEnabled: boolean;
    onRefresh: (feedId: number) => void;
    onAction: FeedActionHandler<Feed>;
    menu: Menu.Handle<Feed>;
}) {
    const pollInterval = feed.pollIntervalMinutes;
    const status = visibleFeedStatus(feed);
    const sourceUrl = feed.siteUrl ?? feed.feedUrl;
    const lastPost = formatRelativeDate(feed.lastPostAt);

    return (
        <>
            <div className="feed-row-identity">
                <FeedSourceIcon feed={feed} sourceUrl={sourceUrl} />
                <div>
                    <span className="feed-row-title">
                        <strong>{feed.title}</strong>
                        {feed.sourceKind === "web" ? (
                            <span className="feed-type-badge">Web</span>
                        ) : null}
                    </span>
                    <a
                        href={sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open ${feed.title} website`}
                    >
                        {feedHost(sourceUrl)}
                    </a>
                </div>
            </div>
            <div className="feed-row-meta">
                <span className="feed-folder-path">
                    {folderPathLabel(feed.folderId, folders)}
                </span>
                <div className="feed-health" data-status={status}>
                    {status !== "healthy" ? (
                        <span className="feed-health-label">
                            {status === "needs_attention" ? (
                                <AlertTriangle aria-hidden="true" size={14} />
                            ) : status === "refreshing" ? (
                                <LoaderCircle
                                    className="spin"
                                    aria-hidden="true"
                                    size={14}
                                />
                            ) : null}
                            {feedStatusLabel(feed, status)}
                        </span>
                    ) : null}
                    {feed.lastError ? (
                        <small title={feed.lastError}>{feed.lastError}</small>
                    ) : null}
                    {feed.deliveryError ? (
                        <small title={feed.deliveryError}>
                            {feed.deliveryError}
                        </small>
                    ) : null}
                    {feed.lastErrorKind === "selection_broken" ? (
                        <button
                            className="feed-repair-button"
                            type="button"
                            onClick={(event) =>
                                onAction(
                                    feed,
                                    "selection",
                                    triggerCenter(event.currentTarget),
                                )
                            }
                        >
                            Repair
                        </button>
                    ) : null}
                </div>
                <span
                    className="feed-update-interval"
                    title={`Updates every ${formatRefreshInterval(feed.pollIntervalMinutes)}`}
                >
                    <span className="sr-only">
                        Updates every{" "}
                        {formatRefreshInterval(feed.pollIntervalMinutes)}
                    </span>
                    <span aria-hidden="true">
                        <span className="feed-mobile-meta-label">every </span>
                        {pollInterval < 60
                            ? `${pollInterval}m`
                            : `${pollInterval / 60}h`}
                    </span>
                </span>
                <time
                    className="feed-last-post"
                    dateTime={feed.lastPostAt ?? undefined}
                    title={formatDate(feed.lastPostAt)}
                >
                    <span className="sr-only">Last post {lastPost}</span>
                    <span aria-hidden="true">
                        <span className="feed-mobile-meta-label">post </span>
                        {lastPost}
                    </span>
                </time>
            </div>
            <div className="feed-row-actions">
                {manualRefreshEnabled ? (
                    <button
                        className="feed-refresh-button"
                        type="button"
                        disabled={feed.refreshing || feed.paused}
                        onClick={() => onRefresh(feed.id)}
                        aria-label={`Refresh ${feed.title}`}
                        title="Refresh feed"
                    >
                        <RefreshCw
                            className={feed.refreshing ? "spin" : ""}
                            aria-hidden="true"
                            size={15}
                        />
                    </button>
                ) : null}
                <Menu.Trigger
                    handle={menu}
                    payload={feed}
                    className="feed-actions-trigger"
                    data-management-feed-id={feed.id}
                    aria-label={`${feed.title} actions`}
                >
                    <MoreHorizontal aria-hidden="true" size={17} />
                </Menu.Trigger>
            </div>
        </>
    );
});

function FolderFeedRow({
    feed,
    feedDrag,
    onAction,
}: {
    feed: Feed;
    feedDrag: FeedDragState;
    onAction: (action: FeedManagementAction, origin: AnimationOrigin) => void;
}) {
    const status = visibleFeedStatus(feed);
    const sourceUrl = feed.siteUrl ?? feed.feedUrl;
    const { ref: dragRef, isDragging: dragging } = useFeedDraggable(feed);
    const moving = feedDrag.movingFeedId === feed.id;

    return (
        <li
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
                    onAction("move", triggerCenter(event.currentTarget))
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
                    <strong>{feed.title}</strong>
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
                <FeedActionMenuItems feed={feed} onAction={onAction} />
            </AnchoredPopover>
        </li>
    );
}

function FolderBranch({
    folder,
    folders,
    feeds,
    expandedLocations,
    feedDrag,
    onToggle,
    onReveal,
    onFeedAction,
    onFolderAction,
}: {
    folder: Folder | null;
    folders: Folder[];
    feeds: Feed[];
    expandedLocations: ReadonlySet<FeedDropTarget>;
    feedDrag: FeedDragState;
    onToggle: (target: FeedDropTarget) => void;
    onReveal: (target: FeedDropTarget) => void;
    onFeedAction: FeedActionHandler<Feed>;
    onFolderAction: FolderActionHandler<Folder>;
}) {
    const folderId = folder?.id ?? null;
    const target = feedDropTarget(folderId);
    const topLevel = folder === null;
    const path = folder ? folderPathLabel(folder.id, folders) : "Top level";
    const childFolders = folder
        ? folders
              .filter((candidate) => candidate.parentId === folder.id)
              .sort((left, right) => left.name.localeCompare(right.name))
        : [];
    const childFeeds = feeds.filter((feed) => feed.folderId === folderId);
    const feedCount = folder
        ? folderBranchFeedCount(folder.id, folders, feeds)
        : childFeeds.length;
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
                        <FolderActionMenuItems
                            onAction={(action, origin) =>
                                onFolderAction(folder, action, origin)
                            }
                        />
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
                        <FolderBranch
                            key={childFolder.id}
                            folder={childFolder}
                            folders={folders}
                            feeds={feeds}
                            expandedLocations={expandedLocations}
                            feedDrag={feedDrag}
                            onToggle={onToggle}
                            onReveal={onReveal}
                            onFeedAction={onFeedAction}
                            onFolderAction={onFolderAction}
                        />
                    ))}
                    {childFeeds.map((feed) => (
                        <FolderFeedRow
                            key={feed.id}
                            feed={feed}
                            feedDrag={feedDrag}
                            onAction={(action, origin) =>
                                onFeedAction(feed, action, origin)
                            }
                        />
                    ))}
                </ul>
            ) : null}
        </li>
    );
}

export default FeedsPage;
