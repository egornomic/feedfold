import {
    ArrowLeft,
    Check,
    ChevronDown,
    ChevronRight,
    CircleHelp,
    Ellipsis,
    Menu as MenuIcon,
    RefreshCw,
    Rss,
    Search,
    X,
} from "lucide-react";
import {
    type FormEvent,
    lazy,
    useEffect,
    useLayoutEffect,
    useRef,
} from "react";
import {
    ARTICLE_SEARCH_MAX_LENGTH,
    type ArticleState,
    type Feed,
    MARK_READ_AGE_DAYS,
    type MarkReadAgeDays,
    type ReadingMode,
} from "../../../shared/types";
import { useInterfaceState } from "../../app/session-state";
import { IconButton } from "../../ui/controls";
import { Menu, MenuItem, MenuPopup } from "../../ui/menu";
import { triggerCenter, useMotionPresence } from "../../ui/motion";
import { readingViews } from "./reading-views";
import { UnreadIndicator } from "./unread-indicator";

const DropdownSelect = lazy(async () => ({
    default: (await import("../../ui/dropdown")).DropdownSelect,
}));

interface ReaderToolbarProps {
    title: string;
    hiddenFilter: {
        feeds: Feed[];
        feedId: number | null;
        onFeedChange: (feedId: number | null) => void;
        onBack: () => void;
    } | null;
    articleState: ArticleState;
    unreadCount: number;
    searchInput: string;
    searchActive: boolean;
    mode: ReadingMode;
    refreshing: boolean;
    markReadPending: boolean;
    hasCollapsedUnread: boolean;
    readingArticle: boolean;
    manualRefreshEnabled: boolean;
    onArticleStateChange: (state: "unread" | "all") => void;
    onSearchInput: (value: string) => void;
    onSearch: (event: FormEvent) => void;
    onClearSearch: () => void;
    onModeChange: (mode: ReadingMode) => void;
    onRefresh: () => void;
    onRefreshAll: () => void;
    onMarkRead: () => void;
    onMarkReadByAge: (days: MarkReadAgeDays) => void;
}

type MarkReadActionProps = Pick<
    ReaderToolbarProps,
    "onMarkRead" | "onMarkReadByAge"
> & { disabled: boolean; markReadLabel: string };

const MARK_OLDER_READ_LABEL = "Mark older articles as read";

export function ReaderToolbar({
    title,
    hiddenFilter,
    articleState,
    unreadCount,
    searchInput,
    searchActive,
    mode,
    refreshing,
    markReadPending,
    hasCollapsedUnread,
    readingArticle,
    manualRefreshEnabled,
    onArticleStateChange,
    onSearchInput,
    onSearch,
    onClearSearch,
    onModeChange,
    onRefresh,
    onRefreshAll,
    onMarkRead,
    onMarkReadByAge,
}: ReaderToolbarProps) {
    const markReadLabel = hasCollapsedUnread
        ? "Mark as read except collapsed articles"
        : "Mark loaded articles as read";
    const navOpen = useInterfaceState((state) => state.navOpen);
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    const setShortcutHelpOpen = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
    const searchOpen = useInterfaceState((state) => state.searchOpen);
    const setSearchOpen = useInterfaceState((state) => state.setSearchOpen);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const searchToggleRef = useRef<HTMLButtonElement>(null);
    const searchExpanded = searchOpen || searchActive || Boolean(searchInput);
    const searchPresence = useMotionPresence(searchExpanded, { subtree: true });
    const searchTooLong = searchInput.trim().length > ARTICLE_SEARCH_MAX_LENGTH;
    const showArticleStateSwitcher =
        !readingArticle &&
        (articleState === "unread" || articleState === "all");

    useLayoutEffect(() => {
        if (searchOpen) {
            searchInputRef.current?.focus();
        }
    }, [searchOpen]);

    useEffect(() => {
        const find = (event: KeyboardEvent) => {
            if (
                (event.metaKey || event.ctrlKey) &&
                event.key.toLowerCase() === "f" &&
                !(
                    event.target instanceof Element &&
                    event.target.closest('[role="dialog"]')
                ) &&
                !readingArticle &&
                !navOpen
            ) {
                event.preventDefault();
                setSearchOpen(true);
                searchInputRef.current?.focus();
            }
        };
        window.addEventListener("keydown", find);
        return () => window.removeEventListener("keydown", find);
    }, [navOpen, readingArticle, setSearchOpen]);

    function closeSearch() {
        setSearchOpen(false);
        onClearSearch();
        searchToggleRef.current?.focus();
    }

    return (
        <header
            className={`reader-toolbar${
                readingArticle
                    ? " is-reading-article"
                    : searchPresence.present
                      ? " is-search-open"
                      : ""
            }`}
        >
            <div className="reader-title-row">
                {hiddenFilter ? (
                    <IconButton
                        label="Back to rules"
                        onClick={hiddenFilter.onBack}
                        className="rules-back-button"
                        tooltip
                    >
                        <ArrowLeft aria-hidden="true" size={19} />
                    </IconButton>
                ) : (
                    <IconButton
                        label="Open navigation"
                        onClick={() => setNavOpen(true)}
                        className="menu-button"
                        tooltip
                    >
                        <MenuIcon aria-hidden="true" size={19} />
                    </IconButton>
                )}
                <div className="scope-title">
                    <h1 dir="auto" title={title}>
                        {title}
                    </h1>
                </div>
                {hiddenFilter && hiddenFilter.feeds.length > 1 ? (
                    <DropdownSelect
                        className="hidden-feed-filter"
                        ariaLabel="Filter by feed"
                        value={String(hiddenFilter.feedId ?? "all")}
                        options={[
                            { value: "all", label: "All feeds" },
                            ...hiddenFilter.feeds.map((feed) => ({
                                value: String(feed.id),
                                label: feed.title,
                            })),
                        ]}
                        onChange={(value) =>
                            hiddenFilter.onFeedChange(
                                value === "all" ? null : Number(value),
                            )
                        }
                    />
                ) : null}
                {showArticleStateSwitcher ? (
                    <fieldset className="segmented-control article-state-switcher">
                        <legend className="sr-only">Article filter</legend>
                        <button
                            type="button"
                            aria-pressed={articleState === "unread"}
                            onClick={() => onArticleStateChange("unread")}
                        >
                            <UnreadIndicator
                                variant="filter"
                                count={unreadCount}
                            />
                        </button>
                        <button
                            type="button"
                            aria-pressed={articleState === "all"}
                            onClick={() => onArticleStateChange("all")}
                        >
                            All articles
                        </button>
                    </fieldset>
                ) : null}
                <button
                    ref={searchToggleRef}
                    className="icon-button search-toggle"
                    type="button"
                    aria-label={
                        searchExpanded ? "Close search" : "Search articles"
                    }
                    aria-expanded={searchExpanded}
                    aria-controls={
                        searchExpanded ? "article-search-form" : undefined
                    }
                    data-tooltip={
                        searchExpanded ? "Close search" : "Search articles"
                    }
                    onClick={() =>
                        searchExpanded ? closeSearch() : setSearchOpen(true)
                    }
                >
                    {searchExpanded ? (
                        <X aria-hidden="true" size={19} />
                    ) : (
                        <Search aria-hidden="true" size={19} />
                    )}
                </button>
                {searchPresence.present ? (
                    <div
                        className="search-presence"
                        data-motion-state={searchPresence.state}
                        ref={searchPresence.ref}
                    >
                        <form
                            id="article-search-form"
                            className="search-form"
                            data-motion-state={searchPresence.state}
                            inert={!searchExpanded}
                            aria-label="Article search"
                            onSubmit={(event) => {
                                if (searchTooLong) {
                                    event.preventDefault();
                                    searchInputRef.current?.focus();
                                    return;
                                }
                                onSearch(event);
                            }}
                            onKeyDown={(event) => {
                                if (event.key !== "Escape") {
                                    return;
                                }
                                event.preventDefault();
                                event.stopPropagation();
                                closeSearch();
                            }}
                        >
                            <Search aria-hidden="true" size={16} />
                            <label className="sr-only" htmlFor="article-search">
                                Search articles
                            </label>
                            <input
                                ref={searchInputRef}
                                id="article-search"
                                type="search"
                                value={searchInput}
                                placeholder="Search titles and article text"
                                aria-invalid={searchTooLong || undefined}
                                aria-describedby={
                                    searchTooLong
                                        ? "article-search-error"
                                        : undefined
                                }
                                onChange={(event) =>
                                    onSearchInput(event.target.value)
                                }
                            />
                            {searchInput || searchActive ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSearchOpen(true);
                                        onClearSearch();
                                        searchInputRef.current?.focus();
                                    }}
                                    aria-label="Clear search"
                                >
                                    <X aria-hidden="true" size={15} />
                                </button>
                            ) : null}
                            <button className="search-submit" type="submit">
                                Search
                            </button>
                        </form>
                        <div
                            id="article-search-error"
                            className="search-error"
                            role="status"
                        >
                            {searchTooLong
                                ? `Use ${ARTICLE_SEARCH_MAX_LENGTH} characters or fewer.`
                                : null}
                        </div>
                    </div>
                ) : null}
                <fieldset className="view-switcher">
                    <legend className="sr-only">Reading view</legend>
                    {readingViews.map(
                        ({ mode: view, label, icon: Icon, shortcut }) => (
                            <button
                                key={view}
                                type="button"
                                aria-label={`${label} view`}
                                data-tooltip={`${label} view (${shortcut})`}
                                aria-pressed={mode === view}
                                onClick={() => onModeChange(view)}
                            >
                                <Icon aria-hidden="true" size={16} />
                            </button>
                        ),
                    )}
                </fieldset>
                {!readingArticle ? (
                    <ReaderOptionsMenu
                        markReadLabel={markReadLabel}
                        articleState={articleState}
                        unreadCount={unreadCount}
                        showArticleFilters={showArticleStateSwitcher}
                        mode={mode}
                        disabled={markReadPending}
                        onArticleStateChange={onArticleStateChange}
                        onModeChange={onModeChange}
                        onMarkRead={onMarkRead}
                        onMarkReadByAge={onMarkReadByAge}
                    />
                ) : null}
                <div className="toolbar-actions">
                    {manualRefreshEnabled ? (
                        <>
                            <IconButton
                                label="Refresh this view (R)"
                                onClick={onRefresh}
                                disabled={refreshing}
                                tooltip
                            >
                                <RefreshCw
                                    className={refreshing ? "spin" : ""}
                                    aria-hidden="true"
                                    size={17}
                                />
                            </IconButton>
                            <IconButton
                                label="Refresh all feeds (Shift+R)"
                                onClick={onRefreshAll}
                                disabled={refreshing}
                                className="refresh-all-action"
                                tooltip
                            >
                                <Rss aria-hidden="true" size={17} />
                            </IconButton>
                        </>
                    ) : null}
                    <MarkReadSplitButton
                        markReadLabel={markReadLabel}
                        disabled={markReadPending}
                        onMarkRead={onMarkRead}
                        onMarkReadByAge={onMarkReadByAge}
                    />
                    <IconButton
                        label="Open keyboard shortcut reference (?)"
                        onClick={(event) => {
                            event.currentTarget.focus({ preventScroll: true });
                            setShortcutHelpOpen(
                                true,
                                triggerCenter(event.currentTarget),
                            );
                        }}
                        className="help-action"
                        tooltip
                    >
                        <CircleHelp aria-hidden="true" size={18} />
                    </IconButton>
                </div>
            </div>
        </header>
    );
}

const READER_OPTIONS_MENU_ID = "reader-options-menu";

function ReaderOptionsMenu({
    markReadLabel,
    articleState,
    unreadCount,
    showArticleFilters,
    mode,
    disabled,
    onArticleStateChange,
    onModeChange,
    onMarkRead,
    onMarkReadByAge,
}: MarkReadActionProps & {
    articleState: ArticleState;
    unreadCount: number;
    showArticleFilters: boolean;
    mode: ReadingMode;
    onArticleStateChange: (state: "unread" | "all") => void;
    onModeChange: (mode: ReadingMode) => void;
}) {
    return (
        <Menu.Root modal={false}>
            <Menu.Trigger
                className="icon-button reader-options-trigger"
                aria-label="Reader options"
            >
                <Ellipsis aria-hidden="true" size={18} />
            </Menu.Trigger>
            <MenuPopup
                id={READER_OPTIONS_MENU_ID}
                className="reader-options-menu dropdown-select-menu dropdown-menu-surface"
                aria-label="Reader options"
            >
                {showArticleFilters ? (
                    <Menu.RadioGroup
                        className="dropdown-select-group"
                        value={articleState}
                        onValueChange={onArticleStateChange}
                        aria-labelledby="article-options-label"
                    >
                        <div
                            id="article-options-label"
                            className="dropdown-select-group-label"
                        >
                            Articles
                        </div>
                        {(["unread", "all"] as const).map((state) => (
                            <Menu.RadioItem
                                key={state}
                                value={state}
                                className="dropdown-select-option"
                                render={<button type="button" />}
                                nativeButton
                                closeOnClick
                            >
                                <span>
                                    {state === "unread" ? (
                                        <UnreadIndicator
                                            variant="filter"
                                            count={unreadCount}
                                        />
                                    ) : (
                                        "All articles"
                                    )}
                                </span>
                                <Menu.RadioItemIndicator>
                                    <Check aria-hidden="true" size={15} />
                                </Menu.RadioItemIndicator>
                            </Menu.RadioItem>
                        ))}
                    </Menu.RadioGroup>
                ) : null}
                <Menu.RadioGroup
                    className="dropdown-select-group"
                    value={mode}
                    onValueChange={onModeChange}
                    aria-labelledby="view-options-label"
                >
                    <div
                        id="view-options-label"
                        className="dropdown-select-group-label"
                    >
                        Reading view
                    </div>
                    {readingViews.map(({ mode: view, label }) => (
                        <Menu.RadioItem
                            key={view}
                            value={view}
                            className="dropdown-select-option"
                            render={<button type="button" />}
                            nativeButton
                            closeOnClick
                        >
                            <span>{label}</span>
                            <Menu.RadioItemIndicator>
                                <Check aria-hidden="true" size={15} />
                            </Menu.RadioItemIndicator>
                        </Menu.RadioItem>
                    ))}
                </Menu.RadioGroup>
                <Menu.Separator className="context-menu-separator" />
                <MenuItem
                    className="dropdown-select-option"
                    disabled={disabled}
                    onClick={onMarkRead}
                >
                    <span>{markReadLabel}</span>
                </MenuItem>
                <Menu.SubmenuRoot disabled={disabled}>
                    <Menu.SubmenuTrigger
                        className="dropdown-select-option"
                        render={<button type="button" />}
                        nativeButton
                        openOnHover={false}
                    >
                        <span>{MARK_OLDER_READ_LABEL}</span>
                        <ChevronRight aria-hidden="true" size={15} />
                    </Menu.SubmenuTrigger>
                    <MenuPopup
                        className="mark-read-menu context-action-menu"
                        aria-label={MARK_OLDER_READ_LABEL}
                        positioner={{ side: "bottom" }}
                    >
                        <MarkReadAgeItems onMarkReadByAge={onMarkReadByAge} />
                    </MenuPopup>
                </Menu.SubmenuRoot>
            </MenuPopup>
        </Menu.Root>
    );
}

const MARK_READ_AGE_LABELS: Record<MarkReadAgeDays, string> = {
    1: "Older than a day",
    2: "Older than two days",
    3: "Older than three days",
    7: "Older than a week",
    14: "Older than two weeks",
};

const MARK_READ_MENU_ID = "mark-read-age-menu";
const MARK_READ_MENU_HEADING_ID = "mark-read-age-menu-heading";

function MarkReadAgeItems({
    onMarkReadByAge,
}: Pick<MarkReadActionProps, "onMarkReadByAge">) {
    return MARK_READ_AGE_DAYS.map((days) => (
        <MenuItem key={days} onClick={() => onMarkReadByAge(days)}>
            {MARK_READ_AGE_LABELS[days]}
        </MenuItem>
    ));
}

function MarkReadSplitButton({
    markReadLabel,
    disabled,
    onMarkRead,
    onMarkReadByAge,
}: MarkReadActionProps) {
    return (
        <div className="mark-read-split-button">
            <IconButton
                label={markReadLabel}
                onClick={onMarkRead}
                disabled={disabled}
                className="mark-read-primary"
                tooltip
            >
                <CheckCheckIcon />
            </IconButton>
            <Menu.Root modal={false} disabled={disabled}>
                <Menu.Trigger
                    className="icon-button mark-read-menu-trigger"
                    aria-label={MARK_OLDER_READ_LABEL}
                    data-tooltip={MARK_OLDER_READ_LABEL}
                    disabled={disabled}
                >
                    <ChevronDown aria-hidden="true" size={16} />
                </Menu.Trigger>
                <MenuPopup
                    id={MARK_READ_MENU_ID}
                    className="mark-read-menu context-action-menu"
                    aria-labelledby={MARK_READ_MENU_HEADING_ID}
                >
                    <p id={MARK_READ_MENU_HEADING_ID}>
                        {MARK_OLDER_READ_LABEL}
                    </p>
                    <MarkReadAgeItems onMarkReadByAge={onMarkReadByAge} />
                </MenuPopup>
            </Menu.Root>
        </div>
    );
}

function CheckCheckIcon() {
    return (
        <span className="check-check" aria-hidden="true">
            <Check size={15} />
            <Check size={15} />
        </span>
    );
}
