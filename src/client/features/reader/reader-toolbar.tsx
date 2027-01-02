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
import { lazy, type ReactNode } from "react";
import {
    ALL_FEEDS,
    feedScope,
    type ReaderRoute,
} from "../../../shared/app-routes";
import {
    MARK_READ_AGE_DAYS,
    type MarkReadAgeDays,
} from "../../../shared/reading-options";
import type { BootstrapData } from "../../../shared/types";
import { UnreadIndicator } from "../../library/unread-indicator";
import type { ArticleFilter, ReadingMode } from "../../session/preferences";
import {
    useInterfaceState,
    useReaderPreferences,
} from "../../session/provider";
import { IconButton } from "../../ui/controls";
import { Menu, MenuItem, MenuPopup } from "../../ui/menu";
import { triggerCenter } from "../../ui/motion";
import { useRefreshFeeds } from "../feeds/refresh";
import {
    readerShortcuts,
    readingViews,
    shortcutLabel,
} from "../navigation/shortcuts";
import { ArticleSearch } from "./article-search";
import type { ReaderNavigation } from "./navigation";
import { readerHeading } from "./reader-state";

const FeedDropdown = lazy(async () => ({
    default: (await import("../../ui/dropdown")).DropdownSelect<number | null>,
}));

interface ReaderToolbarProps {
    bootstrap: BootstrapData;
    navigation: ReaderNavigation;
    displayed: ReaderRoute;
    mode: ReadingMode;
    markRead: MarkReadActions;
}

interface MarkReadActions {
    disabled: boolean;
    loaded: () => void;
    older: (days: MarkReadAgeDays) => void;
}

interface FilterSelection {
    value: ArticleFilter;
    options: { value: ArticleFilter; label: ReactNode }[];
    select: (state: ArticleFilter) => void;
}

const MARK_LOADED_READ_LABEL = "Mark loaded articles as read";
const MARK_OLDER_READ_LABEL = "Mark older articles as read";

export function ReaderToolbar({
    bootstrap,
    navigation,
    displayed,
    mode,
    markRead,
}: ReaderToolbarProps) {
    const refresh = useRefreshFeeds();
    const { singleKeyShortcuts } = bootstrap.settings;
    const refreshing = bootstrap.feeds.some((feed) => feed.refreshing);
    const { title, unreadCount } = readerHeading(bootstrap, displayed);
    const readingArticle = navigation.routedArticleId !== null;
    const hidden = displayed.state === "hidden" && !readingArticle;
    const { selectScope, changeReadingMode } = navigation;
    const setArticleFilter = useReaderPreferences(
        (state) => state.setArticleFilter,
    );
    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    const setShortcutHelpOpen = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
    const filter: FilterSelection | null =
        !readingArticle &&
        (displayed.state === "unread" || displayed.state === "all")
            ? {
                  value: displayed.state,
                  options: [
                      {
                          value: "unread",
                          label: (
                              <UnreadIndicator
                                  variant="filter"
                                  count={unreadCount}
                              />
                          ),
                      },
                      { value: "all", label: "All articles" },
                  ],
                  select: (state) => {
                      setArticleFilter(state);
                      selectScope(displayed, state);
                  },
              }
            : null;

    return (
        <header
            className={
                readingArticle
                    ? "reader-toolbar is-reading-article"
                    : "reader-toolbar"
            }
        >
            <div className="reader-title-row">
                {hidden ? (
                    <IconButton
                        label="Back to rules"
                        onClick={() =>
                            navigation.navigate({ kind: "rules" }, "replace")
                        }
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
                {hidden && bootstrap.feeds.length > 1 ? (
                    <FeedDropdown
                        className="hidden-feed-filter"
                        ariaLabel="Filter by feed"
                        value={displayed.scopeId}
                        options={[
                            { value: null, label: "All feeds" },
                            ...bootstrap.feeds.map((feed) => ({
                                value: feed.id,
                                label: feed.title,
                            })),
                        ]}
                        onChange={(value) =>
                            selectScope(feedScope(value), "hidden")
                        }
                    />
                ) : null}
                {filter && (
                    <fieldset className="segmented-control article-state-switcher">
                        <legend className="sr-only">Article filter</legend>
                        {filter.options.map(({ value, label }) => (
                            <button
                                key={value}
                                type="button"
                                aria-pressed={filter.value === value}
                                onClick={() => filter.select(value)}
                            >
                                {label}
                            </button>
                        ))}
                    </fieldset>
                )}
                <ArticleSearch
                    route={navigation.readerRoute}
                    onSearch={navigation.searchArticles}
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
                                data-tooltip={shortcutLabel(
                                    `${label} view`,
                                    shortcut,
                                    singleKeyShortcuts,
                                )}
                                aria-pressed={mode === view}
                                onClick={() => changeReadingMode(view)}
                            >
                                <Icon aria-hidden="true" size={16} />
                            </button>
                        ),
                    )}
                </fieldset>
                {!readingArticle ? (
                    <ReaderOptionsMenu
                        filter={filter}
                        mode={mode}
                        onModeChange={changeReadingMode}
                        markRead={markRead}
                    />
                ) : null}
                <div className="toolbar-actions">
                    {bootstrap.capabilities.manualRefresh ? (
                        <>
                            <IconButton
                                label={shortcutLabel(
                                    "Refresh this view",
                                    readerShortcuts.refresh,
                                    singleKeyShortcuts,
                                )}
                                onClick={() =>
                                    void refresh(navigation.readerRoute)
                                }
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
                                label={shortcutLabel(
                                    "Refresh all feeds",
                                    `Shift+${readerShortcuts.refresh}`,
                                    singleKeyShortcuts,
                                )}
                                onClick={() => void refresh(ALL_FEEDS)}
                                disabled={refreshing}
                                className="refresh-all-action"
                                tooltip
                            >
                                <Rss aria-hidden="true" size={17} />
                            </IconButton>
                        </>
                    ) : null}
                    <MarkReadSplitButton {...markRead} />
                    <IconButton
                        label={shortcutLabel(
                            "Open keyboard shortcut reference",
                            readerShortcuts.help,
                            singleKeyShortcuts,
                        )}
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

function Choice({
    value,
    label,
}: {
    value: ArticleFilter | ReadingMode;
    label: ReactNode;
}) {
    return (
        <Menu.RadioItem
            value={value}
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
    );
}

function ReaderOptionsMenu({
    filter,
    mode,
    onModeChange,
    markRead,
}: {
    filter: FilterSelection | null;
    mode: ReadingMode;
    onModeChange: (mode: ReadingMode) => void;
    markRead: MarkReadActions;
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
                id="reader-options-menu"
                className="reader-options-menu dropdown-select-menu dropdown-menu-surface"
                aria-label="Reader options"
            >
                {filter ? (
                    <Menu.RadioGroup
                        className="dropdown-select-group"
                        value={filter.value}
                        onValueChange={filter.select}
                        aria-labelledby="article-options-label"
                    >
                        <div
                            id="article-options-label"
                            className="dropdown-select-group-label"
                        >
                            Articles
                        </div>
                        {filter.options.map((option) => (
                            <Choice key={option.value} {...option} />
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
                    {readingViews.map(({ mode, label }) => (
                        <Choice key={mode} value={mode} label={label} />
                    ))}
                </Menu.RadioGroup>
                <Menu.Separator className="context-menu-separator" />
                <MenuItem
                    className="dropdown-select-option"
                    disabled={markRead.disabled}
                    onClick={markRead.loaded}
                >
                    <span>{MARK_LOADED_READ_LABEL}</span>
                </MenuItem>
                <Menu.SubmenuRoot disabled={markRead.disabled}>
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
                        <MarkReadAgeItems older={markRead.older} />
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

const MARK_READ_MENU_HEADING_ID = "mark-read-age-menu-heading";

function MarkReadAgeItems({ older }: Pick<MarkReadActions, "older">) {
    return MARK_READ_AGE_DAYS.map((days) => (
        <MenuItem key={days} onClick={() => older(days)}>
            {MARK_READ_AGE_LABELS[days]}
        </MenuItem>
    ));
}

function MarkReadSplitButton({ disabled, loaded, older }: MarkReadActions) {
    return (
        <div className="mark-read-split-button">
            <IconButton
                label={MARK_LOADED_READ_LABEL}
                onClick={loaded}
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
                    id="mark-read-age-menu"
                    className="mark-read-menu context-action-menu"
                    aria-labelledby={MARK_READ_MENU_HEADING_ID}
                >
                    <p id={MARK_READ_MENU_HEADING_ID}>
                        {MARK_OLDER_READ_LABEL}
                    </p>
                    <MarkReadAgeItems older={older} />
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
