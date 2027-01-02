import { Folder } from "lucide-react";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import type { Feed, Folder as FolderType } from "../../../shared/types";
import { Menu, MenuItem, MenuPopup } from "../../ui/menu";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";
import {
    FeedActionMenuItems,
    FolderActionMenuItems,
} from "../feeds/feed-management";
import { ADD_FEED_SOURCE_OPTIONS } from "../feeds/feed-source-options";

type MenuTarget =
    { kind: "feed"; feed: Feed } | { kind: "folder"; folder: FolderType };
export type SidebarContextMenuState = (MenuTarget | { kind: "add" }) & {
    trigger: HTMLButtonElement;
    left: number;
    top: number;
};

export function itemMenu(
    target: MenuTarget,
    open: (state: SidebarContextMenuState) => void,
) {
    return {
        trigger: {
            onContextMenu(event: React.MouseEvent<HTMLButtonElement>) {
                event.preventDefault();
                event.stopPropagation();
                open({
                    ...target,
                    trigger: event.currentTarget,
                    left: event.clientX,
                    top: event.clientY,
                });
            },
            onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
                if (
                    event.key !== "ContextMenu" &&
                    !(event.shiftKey && event.key === "F10")
                ) {
                    return;
                }
                event.preventDefault();
                const trigger = event.currentTarget;
                const bounds = trigger.getBoundingClientRect();
                open({
                    ...target,
                    trigger,
                    left: bounds.left + 24,
                    top: bounds.bottom - 4,
                });
            },
        },
        onClick(event: React.MouseEvent<HTMLButtonElement>) {
            const trigger = event.currentTarget;
            const bounds = trigger.getBoundingClientRect();
            open({
                ...target,
                trigger,
                left: bounds.right,
                top: bounds.bottom,
            });
        },
    };
}

export function SidebarContextMenu({
    state,
    onClose,
    onAddSubscription,
    onAddFolder,
}: {
    state: SidebarContextMenuState;
    onAddSubscription: (sourceType: AddFeedSourceType) => void;
    onAddFolder: (origin: AnimationOrigin) => void;
    onClose: () => void;
}) {
    return (
        <Menu.Root
            defaultOpen
            modal={false}
            onOpenChange={(open) => {
                if (!open) {
                    onClose();
                }
            }}
        >
            <MenuPopup
                id={state.kind === "add" ? "sidebar-add-menu" : undefined}
                className="sidebar-context-menu context-action-menu"
                aria-label={
                    state.kind === "add"
                        ? "Add subscription or folder"
                        : `${state.kind === "feed" ? state.feed.title : state.folder.name} actions`
                }
                finalFocus={() => state.trigger}
                onFocus={(event) => {
                    if (event.target === event.currentTarget) {
                        event.currentTarget
                            .querySelector<HTMLButtonElement>(
                                "button:not(:disabled)",
                            )
                            ?.focus();
                    }
                }}
                onKeyDown={(event) => {
                    if (event.key === "Tab") {
                        event.preventDefault();
                        onClose();
                    }
                }}
                positioner={{
                    anchor: {
                        getBoundingClientRect: () =>
                            new DOMRect(state.left, state.top, 0, 0),
                    },
                    align: "start",
                    sideOffset: 0,
                }}
                onContextMenu={(event) => event.preventDefault()}
            >
                {state.kind === "add" ? (
                    <>
                        {ADD_FEED_SOURCE_OPTIONS.map(
                            ({ value, label, icon: Icon }) => (
                                <MenuItem
                                    key={value}
                                    onClick={() => onAddSubscription(value)}
                                >
                                    <Icon aria-hidden="true" size={16} />
                                    {label}
                                </MenuItem>
                            ),
                        )}
                        <hr className="context-menu-separator" />
                        <MenuItem
                            onClick={(event) =>
                                onAddFolder(triggerCenter(event.currentTarget))
                            }
                        >
                            <Folder aria-hidden="true" size={16} />
                            New folder
                        </MenuItem>
                    </>
                ) : state.kind === "feed" ? (
                    <FeedActionMenuItems
                        feedId={state.feed.id}
                        sourceKind={state.feed.sourceKind}
                    />
                ) : (
                    <FolderActionMenuItems folderId={state.folder.id} />
                )}
            </MenuPopup>
        </Menu.Root>
    );
}
