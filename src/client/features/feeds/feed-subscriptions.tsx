import {
    AlertTriangle,
    ListFilter,
    LoaderCircle,
    MoreHorizontal,
    Plus,
    RefreshCw,
    Rss,
} from "lucide-react";
import { memo, useState } from "react";
import {
    type ContextProp,
    type ItemProps,
    type ListProps,
    Virtuoso,
} from "react-virtuoso";
import { feedScope } from "../../../shared/app-routes";
import type { Feed } from "../../../shared/types";
import { feedStatusLabel, visibleFeedStatus } from "../../library/feed-status";
import { useInterfaceState } from "../../session/provider";
import { Menu, MenuPopup } from "../../ui/menu";
import { triggerCenter } from "../../ui/motion";
import { FeedSourceIcon } from "./feed-favicon";
import {
    defaultFilters,
    FeedFilterBar,
    type FeedFilters,
    filterFeeds,
} from "./feed-filters";
import {
    feedHost,
    formatDate,
    formatRefreshInterval,
    formatRelativeDate,
} from "./feed-format";
import { FeedActionMenuItems } from "./feed-management";
import { useRefreshFeeds } from "./refresh";

function FeedRows({
    context: _context,
    ...props
}: ListProps<HTMLUListElement> & ContextProp<number>) {
    return (
        <ul
            {...props}
            className="feed-management-rows"
            aria-label="Subscriptions"
        />
    );
}

function FeedRow({
    item,
    context,
    ...props
}: ItemProps<Feed> & ContextProp<number>) {
    return (
        <li
            {...props}
            className="feed-management-row"
            data-feed-status={visibleFeedStatus(item)}
            aria-posinset={props["data-item-index"] + 1}
            aria-setsize={context}
        />
    );
}

export function FeedSubscriptions({
    scrollParent,
    feeds,
    folderLabel,
    manualRefresh,
    onAddFeed,
    filters,
    setFilters,
}: {
    scrollParent: HTMLElement | null;
    feeds: Feed[];
    folderLabel: (id: number | null) => string;
    manualRefresh: boolean;
    onAddFeed: () => void;
    filters: FeedFilters;
    setFilters: (next: FeedFilters) => void;
}) {
    const [subscriptionMenu] = useState(Menu.createHandle<Feed>);
    const filteredFeeds = filterFeeds(feeds, folderLabel, filters);
    return (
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

                {feeds.length > 0 && (
                    <FeedFilterBar
                        feeds={feeds}
                        filters={filters}
                        setFilters={setFilters}
                        count={filteredFeeds.length}
                    />
                )}
                {feeds.length === 0 ? (
                    <div className="section-empty">
                        <Rss aria-hidden="true" size={22} />
                        <h3>No feeds yet</h3>
                        <p>
                            Add a website or feed URL, or import subscriptions
                            from an OPML file.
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
                ) : filteredFeeds.length === 0 ? (
                    <div className="section-empty filtered-empty">
                        <ListFilter aria-hidden="true" size={22} />
                        <h3>No matching feeds</h3>
                        <p>Try another search or reset the current filters.</p>
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => setFilters(defaultFilters)}
                        >
                            Reset view
                        </button>
                    </div>
                ) : null}
                {scrollParent && filteredFeeds.length > 0 && (
                    <div className="feed-management-list">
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
                        <Virtuoso
                            customScrollParent={scrollParent}
                            components={{ List: FeedRows, Item: FeedRow }}
                            data={filteredFeeds}
                            context={filteredFeeds.length}
                            computeItemKey={(_, feed) => feed.id}
                            initialItemCount={Math.min(
                                12,
                                filteredFeeds.length,
                            )}
                            minOverscanItemCount={5}
                            itemContent={(_, feed) => (
                                <FeedRowContent
                                    feed={feed}
                                    folderLabel={folderLabel(feed.folderId)}
                                    manualRefreshEnabled={manualRefresh}
                                    menu={subscriptionMenu}
                                />
                            )}
                        />
                        <Menu.Root handle={subscriptionMenu} modal={false}>
                            {({ payload: feed }) =>
                                feed && (
                                    <MenuPopup
                                        className="management-actions-popover dropdown-menu-surface context-action-menu"
                                        aria-label={`${feed.title} actions`}
                                    >
                                        <FeedActionMenuItems
                                            feedId={feed.id}
                                            sourceKind={feed.sourceKind}
                                        />
                                    </MenuPopup>
                                )
                            }
                        </Menu.Root>
                    </div>
                )}
            </section>
        </div>
    );
}

const FeedRowContent = memo(function FeedRowContent({
    feed,
    folderLabel,
    manualRefreshEnabled,
    menu,
}: {
    feed: Feed;
    folderLabel: string;
    manualRefreshEnabled: boolean;
    menu: Menu.Handle<Feed>;
}) {
    const open = useInterfaceState((state) => state.setManagementRequest);
    const refresh = useRefreshFeeds();
    const pollInterval = feed.pollIntervalMinutes;
    const intervalLabel = `Updates every ${formatRefreshInterval(pollInterval)}`;
    const status = visibleFeedStatus(feed);
    const sourceUrl = feed.siteUrl ?? feed.feedUrl;
    const lastPost = formatRelativeDate(feed.lastPostAt);

    return (
        <>
            <div className="feed-row-identity">
                <FeedSourceIcon feed={feed} sourceUrl={sourceUrl} />
                <div>
                    <span className="feed-row-title">
                        <strong dir="auto" title={feed.title}>
                            {feed.title}
                        </strong>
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
                <span className="feed-folder-path" dir="auto">
                    {folderLabel}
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
                            {feedStatusLabel(feed)}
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
                                open({
                                    kind: "web-feed-selection",
                                    feedId: feed.id,
                                    origin: triggerCenter(event.currentTarget),
                                })
                            }
                        >
                            Repair
                        </button>
                    ) : null}
                </div>
                <span className="feed-update-interval" title={intervalLabel}>
                    <span className="sr-only">{intervalLabel}</span>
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
                        onClick={() => void refresh(feedScope(feed.id))}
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
