import { ListFilter, Search, X } from "lucide-react";
import { type MouseEvent, useCallback, useRef, useState } from "react";
import type { Feed, FeedSourceKind } from "../../../shared/types.js";
import {
    FEED_STATUS_LABELS,
    type VisibleFeedStatus,
    visibleFeedStatus,
} from "../../library/feed-status.js";
import { DropdownSelect } from "../../ui/dropdown.js";
import { formatNumber } from "../../ui/number-format.js";
import { useFindShortcut } from "../navigation/page-focus.js";

const FEED_STATUSES = Object.keys(FEED_STATUS_LABELS) as VisibleFeedStatus[];

export interface FeedFilters {
    query: string;
    type: "all" | FeedSourceKind;
    status: "all" | VisibleFeedStatus;
}

export const defaultFilters: FeedFilters = {
    query: "",
    type: "all",
    status: "all",
};

export function filterFeeds(
    feeds: Feed[],
    folderLabel: (id: number | null) => string,
    { query, type, status }: FeedFilters,
): Feed[] {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return feeds.filter((feed) => {
        if (
            (type !== "all" && feed.sourceKind !== type) ||
            (status !== "all" && visibleFeedStatus(feed) !== status)
        ) {
            return false;
        }
        if (!normalizedQuery) {
            return true;
        }
        return [
            feed.title,
            feed.feedUrl,
            feed.siteUrl,
            folderLabel(feed.folderId),
        ]
            .filter(Boolean)
            .join(" ")
            .toLocaleLowerCase()
            .includes(normalizedQuery);
    });
}

function countLabel(label: string, count: number) {
    return `${label} (${formatNumber(count)})`;
}

export function FeedFilterBar({
    feeds,
    filters,
    setFilters,
    count,
}: {
    feeds: Feed[];
    filters: FeedFilters;
    setFilters: (next: FeedFilters) => void;
    count: number;
}) {
    const [open, setOpen] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const findFeed = useCallback(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
        searchRef.current?.scrollIntoView({ block: "nearest" });
    }, []);
    useFindShortcut(findFeed);

    function reset(event: MouseEvent, query = "") {
        setFilters({ ...defaultFilters, query });
        if (event.detail === 0) {
            searchRef.current?.focus();
        }
    }

    const { query, type, status } = filters;
    const active = Number(type !== "all") + Number(status !== "all");
    const published = feeds.filter(
        (feed) => feed.sourceKind === "published",
    ).length;
    const byStatus = Map.groupBy(feeds, visibleFeedStatus);
    const total = formatNumber(feeds.length);

    const tools = (
        <div className="feed-tools">
            <label className="management-search feed-search-field">
                <Search aria-hidden="true" size={16} />
                <span className="sr-only">Search feeds or folders</span>
                <input
                    ref={searchRef}
                    type="search"
                    value={query}
                    placeholder="Feeds or folders"
                    onChange={(event) =>
                        setFilters({ ...filters, query: event.target.value })
                    }
                />
            </label>
            <button
                type="button"
                className="secondary-button feed-filter-toggle"
                aria-expanded={open}
                aria-controls="feed-filter-panel"
                onClick={() => setOpen((current) => !current)}
            >
                <ListFilter aria-hidden="true" size={16} />
                Filters
                {active > 0 && <span className="filter-count">{active}</span>}
            </button>
            <fieldset
                id="feed-filter-panel"
                className="feed-filter-panel"
                data-open={open || undefined}
            >
                <legend className="sr-only">Filter subscriptions</legend>
                <div className="feed-filter-field">
                    <span>Type</span>
                    <DropdownSelect
                        ariaLabel="Feed type"
                        value={type}
                        options={[
                            {
                                value: "all",
                                label: countLabel("All types", feeds.length),
                            },
                            {
                                value: "published",
                                label: countLabel("Published", published),
                            },
                            {
                                value: "web",
                                label: countLabel(
                                    "Web",
                                    feeds.length - published,
                                ),
                            },
                        ]}
                        onChange={(type) => setFilters({ ...filters, type })}
                    />
                </div>
                <div className="feed-filter-field">
                    <span>Status</span>
                    <DropdownSelect
                        ariaLabel="Feed status"
                        value={status}
                        options={[
                            {
                                value: "all",
                                label: countLabel("All statuses", feeds.length),
                            },
                            ...FEED_STATUSES.map((value) => ({
                                value,
                                label: countLabel(
                                    FEED_STATUS_LABELS[value],
                                    byStatus.get(value)?.length ?? 0,
                                ),
                            })),
                        ]}
                        onChange={(status) =>
                            setFilters({ ...filters, status })
                        }
                    />
                </div>
                {active > 0 && (
                    <button
                        className="quiet-button feed-filter-clear"
                        type="button"
                        onClick={(event) => reset(event, query)}
                    >
                        <X aria-hidden="true" size={14} />
                        Clear
                    </button>
                )}
            </fieldset>
            <p className="feed-result-count" aria-live="polite">
                {query.trim() || active ? (
                    <>
                        <strong>{formatNumber(count)}</strong> of {total}
                    </>
                ) : (
                    <>
                        <strong>{total}</strong>{" "}
                        {feeds.length === 1 ? "feed" : "feeds"}
                    </>
                )}
            </p>
        </div>
    );
    if (count > 0) {
        return tools;
    }
    return (
        <>
            {tools}
            <div className="section-empty filtered-empty">
                <ListFilter aria-hidden="true" size={22} />
                <h3>No matching feeds</h3>
                <p>Try another search or reset the current filters.</p>
                <button
                    className="secondary-button"
                    type="button"
                    onClick={reset}
                >
                    Reset view
                </button>
            </div>
        </>
    );
}
