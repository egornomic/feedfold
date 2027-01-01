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
} from "lucide-react";
import { lazy } from "react";
import type { ReaderRoute } from "../../../shared/app-routes";
import type { ArticleState } from "../../../shared/article-query";
import {
    MARK_READ_AGE_DAYS,
    type MarkReadAgeDays,
} from "../../../shared/reading-options";
import type { Feed, ReadingMode } from "../../../shared/types";
import { readingViews } from "../../library/reading-views";
import { UnreadIndicator } from "../../library/unread-indicator";
import { useInterfaceState } from "../../session/provider";
import { IconButton } from "../../ui/controls";
import { Menu, MenuItem, MenuPopup } from "../../ui/menu";
import { triggerCenter } from "../../ui/motion";
import { ArticleSearch } from "./article-search";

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
    searchRoute: ReaderRoute;
    mode: ReadingMode;
    refreshing: boolean;
    markReadPending: boolean;
    readingArticle: boolean;
    manualRefreshEnabled: boolean;
    onArticleStateChange: (state: "unread" | "all") => void;
    onSearch: (query: string) => void;
    onModeChange: (mode: ReadingMode) => void;
    onRefresh: () => void;
    onRefreshAll: () => void;
    onMarkRead: () => void;
    onMarkReadByAge: (days: MarkReadAgeDays) => void;
}

type MarkReadActionProps = Pick<
    ReaderToolbarProps,
    "onMarkRead" | "onMarkReadByAge"
> & { disabled: boolean };

const MARK_LOADED_READ_LABEL = "Mark loaded articles as read";
const MARK_OLDER_READ_LABEL = "Mark older articles as read";

export function ReaderToolbar({
    title,
    hiddenFilter,
    articleState,
    unreadCount,
    searchRoute,
    mode,
    refreshing,
    markReadPending,
    readingArticle,
    manualRefreshEnabled,
    onArticleStateChange,
    onSearch,
    onModeChange,
    onRefresh,
    onRefreshAll,
    onMarkRead,
    onMarkReadByAge,
}: ReaderToolbarProps) {
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    const setShortcutHelpOpen = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
    const showArticleStateSwitcher =
        !readingArticle &&
        (articleState === "unread" || articleState === "all");

    return (
        <header
            className={
                readingArticle
                    ? "reader-toolbar is-reading-article"
                    : "reader-toolbar"
            }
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
                <ArticleSearch
                    route={searchRoute}
                    onSearch={onSearch}
                    readingArticle={readingArticle}
                />
                <fieldset className="segmented-control view-switcher">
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
                        articleState={
                            showArticleStateSwitcher ? articleState : null
                        }
                        unreadCount={unreadCount}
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
    articleState,
    unreadCount,
    mode,
    disabled,
    onArticleStateChange,
    onModeChange,
    onMarkRead,
    onMarkReadByAge,
}: MarkReadActionProps & {
    articleState: "unread" | "all" | null;
    unreadCount: number;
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
                {articleState ? (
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
                    <span>{MARK_LOADED_READ_LABEL}</span>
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
    disabled,
    onMarkRead,
    onMarkReadByAge,
}: MarkReadActionProps) {
    return (
        <div className="mark-read-split-button">
            <IconButton
                label={MARK_LOADED_READ_LABEL}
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
