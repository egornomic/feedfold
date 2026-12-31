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
import type { FeedSourceKind } from "../../../shared/types";
import type { ManagementRequest } from "../../session/interface";
import { useInterfaceState } from "../../session/provider";
import { MenuItem } from "../../ui/menu";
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

export function FeedActionMenuItems({
    feedId,
    sourceKind,
}: {
    feedId: number;
    sourceKind: FeedSourceKind;
}) {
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
            <ActionItem
                request={{ kind: "move-feed", feedId }}
                icon={Folder}
                label="Move to folder"
            />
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
    return (
        <>
            <ActionItem
                request={{ kind: "folder-settings", folderId }}
                icon={Settings}
                label="Folder settings"
            />
            <ActionItem
                request={{ kind: "add-feed-to-folder", folderId }}
                icon={Rss}
                label="Add feed to folder"
            />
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
