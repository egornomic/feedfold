import { useQuery } from "@tanstack/react-query";
import {
    Edit3,
    Folder,
    FolderPlus,
    ListFilter,
    MousePointer2,
    Rss,
    Settings,
    Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import type { FeedSourceKind } from "../../../shared/types";
import { bootstrapQuery } from "../../library/queries";
import type { ManagementRequest } from "../../session/interface";
import { useInterfaceState } from "../../session/provider";
import { Menu, MenuItem, MenuPopup } from "../../ui/menu";
import { triggerCenter } from "../../ui/motion";

function ActionItem({
    request,
    icon: Icon,
    label,
}: {
    request: ManagementRequest;
    icon: typeof Settings;
    label: string;
}) {
    const open = useInterfaceState((state) => state.setManagementRequest);
    const destructive =
        request.kind === "delete-folder" || request.kind === "unsubscribe-feed";
    return (
        <MenuItem
            className={destructive ? "danger-menu-item" : ""}
            onClick={(event) =>
                open({ ...request, origin: triggerCenter(event.currentTarget) })
            }
        >
            <Icon aria-hidden="true" size={15} />
            {label}
        </MenuItem>
    );
}

function useCanMoveFeeds() {
    const { data } = useQuery({
        ...bootstrapQuery(),
        enabled: false,
        select: ({ folders, feeds }) => folders.length > 0 && feeds.length > 0,
    });
    return data;
}

export function FeedActionMenuItems({
    feedId,
    sourceKind,
}: {
    feedId: number;
    sourceKind: FeedSourceKind;
}) {
    const canMove = useCanMoveFeeds();
    return (
        <>
            <ActionItem
                request={{ kind: "feed-settings", feedId }}
                icon={Settings}
                label="Feed settings"
            />
            {sourceKind === "web" && (
                <ActionItem
                    request={{ kind: "web-feed-selection", feedId }}
                    icon={MousePointer2}
                    label="Edit page selection"
                />
            )}
            <ActionItem
                request={{ kind: "rename-feed", feedId }}
                icon={Edit3}
                label="Rename feed"
            />
            {canMove && (
                <ActionItem
                    request={{ kind: "move-feed", feedId }}
                    icon={Folder}
                    label="Move to folder"
                />
            )}
            <ActionItem
                request={{ kind: "create-feed-rule", feedId }}
                icon={ListFilter}
                label="Create rule"
            />
            <hr className="context-menu-separator" />
            <ActionItem
                request={{ kind: "unsubscribe-feed", feedId }}
                icon={Trash2}
                label="Unsubscribe from feed"
            />
        </>
    );
}

export function FolderActionMenuItems({ folderId }: { folderId: number }) {
    const canMove = useCanMoveFeeds();
    return (
        <>
            <ActionItem
                request={{ kind: "folder-settings", folderId }}
                icon={Settings}
                label="Folder settings"
            />
            {canMove && (
                <ActionItem
                    request={{ kind: "add-feed-to-folder", folderId }}
                    icon={Rss}
                    label="Add feed to folder"
                />
            )}
            <ActionItem
                request={{ kind: "create-subfolder", folderId }}
                icon={FolderPlus}
                label="Add subfolder"
            />
            <ActionItem
                request={{ kind: "create-folder-rule", folderId }}
                icon={ListFilter}
                label="Create rule"
            />
            <hr className="context-menu-separator" />
            <ActionItem
                request={{ kind: "delete-folder", folderId }}
                icon={Trash2}
                label="Delete folder"
            />
        </>
    );
}

export function AnchoredPopover({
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
