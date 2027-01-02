import { Plus, RefreshCw } from "lucide-react";
import { startTransition, useCallback, useEffect, useState } from "react";
import type {
    AddFeedSourceType,
    AppView,
    ReaderRoute,
} from "../../../shared/app-routes";
import type { BootstrapData } from "../../../shared/types";
import { useInterfaceState } from "../../session/provider";
import { useFeedDropTarget } from "../feeds/feed-drag";
import { useRefreshFeeds } from "../feeds/refresh";
import { readerShortcuts, shortcutLabel } from "./shortcuts";
import {
    SidebarContextMenu,
    type SidebarContextMenuState,
} from "./sidebar-menu";
import { type ScopeButton, SidebarTree } from "./sidebar-tree";

export interface SubscriptionNavigation {
    bootstrap: BootstrapData;
    selection: ReaderRoute;
    currentView: AppView;
    scopeButton: ScopeButton;
    onAddSubscription: (sourceType?: AddFeedSourceType) => void;
}

export function SidebarSubscriptions({
    bootstrap,
    currentView,
    selection,
    scopeButton,
    onAddSubscription,
}: SubscriptionNavigation) {
    const { singleKeyShortcuts } = bootstrap.settings;
    const hasFeeds = bootstrap.feeds.length > 0;
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const [contextMenu, setContextMenu] =
        useState<SidebarContextMenuState | null>(null);
    const [scrollParent, setScrollParent] = useState<HTMLDivElement | null>(
        null,
    );

    // Let React yield to the reader while mounting large subscription trees.
    const [treeReady, setTreeReady] = useState(currentView !== "reader");
    useEffect(() => {
        startTransition(() => setTreeReady(true));
    }, []);

    const refresh = useRefreshFeeds();
    const refreshing = bootstrap.feeds.some((feed) => feed.refreshing);
    const closeContextMenu = useCallback(() => {
        contextMenu?.trigger.focus();
        setContextMenu(null);
    }, [contextMenu]);

    const openMenu = useCallback((menu: SidebarContextMenuState) => {
        menu.trigger.focus();
        setContextMenu(menu);
    }, []);

    const {
        ref: topLevelRef,
        available: topLevelDropAvailable,
        isDropTarget: topLevelDropActive,
    } = useFeedDropTarget(null, "Top level");

    return (
        <div ref={setScrollParent} className="sidebar-scroll">
            <fieldset
                className={
                    "sidebar-section-heading " +
                    "sidebar-top-level-drop" +
                    `${topLevelDropAvailable ? " is-feed-drop-available" : ""}` +
                    `${topLevelDropActive ? " is-feed-drop-target" : ""}`
                }
                aria-label={
                    topLevelDropAvailable
                        ? "Move feed to top level"
                        : "Subscription actions"
                }
                ref={topLevelRef}
            >
                <span>
                    {topLevelDropActive
                        ? "Drop at top level"
                        : topLevelDropAvailable
                          ? "Top level"
                          : "Subscriptions"}
                </span>
                <span className="sidebar-section-actions">
                    {bootstrap.capabilities.manualRefresh ? (
                        <button
                            type="button"
                            onClick={() => void refresh(selection)}
                            disabled={refreshing}
                            aria-label="Refresh feeds"
                            title={shortcutLabel(
                                "Refresh feeds",
                                readerShortcuts.refresh,
                                singleKeyShortcuts && currentView === "reader",
                            )}
                        >
                            <RefreshCw
                                className={refreshing ? "spin" : ""}
                                aria-hidden="true"
                                size={14}
                            />
                        </button>
                    ) : null}
                    <button
                        type="button"
                        aria-label="Add subscription or folder"
                        title="Add subscription or folder"
                        aria-haspopup="menu"
                        aria-expanded={contextMenu?.kind === "add"}
                        aria-controls={
                            contextMenu?.kind === "add"
                                ? "sidebar-add-menu"
                                : undefined
                        }
                        onClick={(event) => {
                            const trigger = event.currentTarget;
                            const bounds = trigger.getBoundingClientRect();
                            if (contextMenu?.kind === "add") {
                                closeContextMenu();
                            } else {
                                setContextMenu({
                                    kind: "add",
                                    trigger,
                                    left: bounds.left,
                                    top: bounds.bottom + 4,
                                });
                            }
                        }}
                        onKeyDown={(event) => {
                            if (
                                event.key !== "ArrowDown" &&
                                event.key !== "ArrowUp"
                            ) {
                                return;
                            }
                            event.preventDefault();
                            event.currentTarget.click();
                        }}
                    >
                        <Plus aria-hidden="true" size={15} />
                    </button>
                </span>
            </fieldset>

            {treeReady && (hasFeeds || bootstrap.folders.length > 0) && (
                <SidebarTree
                    scrollParent={scrollParent}
                    bootstrap={bootstrap}
                    currentView={currentView}
                    selection={selection}
                    scopeButton={scopeButton}
                    onOpenMenu={openMenu}
                />
            )}
            {treeReady && !hasFeeds && (
                <button
                    className="sidebar-empty"
                    type="button"
                    onClick={() => onAddSubscription()}
                >
                    <Plus aria-hidden="true" size={15} />
                    Add your first feed
                </button>
            )}
            {contextMenu ? (
                <SidebarContextMenu
                    state={contextMenu}
                    onClose={closeContextMenu}
                    onAddSubscription={(sourceType) => {
                        closeContextMenu();
                        onAddSubscription(sourceType);
                    }}
                    onAddFolder={(origin) => {
                        closeContextMenu();
                        setManagementRequest({
                            kind: "create-folder",
                            origin,
                        });
                    }}
                />
            ) : null}
        </div>
    );
}
