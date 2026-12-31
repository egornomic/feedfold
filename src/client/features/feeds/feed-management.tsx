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
import type { Feed, FeedSourceKind } from "../../../shared/types";
import type {
    FeedManagementAction,
    FolderManagementAction,
} from "../../session/interface";
import { MenuItem } from "../../ui/menu";
import { type AnimationOrigin, triggerCenter } from "../../ui/motion";

export function FeedActionMenuItems({
    feed,
    sourceKind,
    onAction,
}: {
    feed?: Feed;
    sourceKind?: FeedSourceKind;
    onAction: (action: FeedManagementAction, origin: AnimationOrigin) => void;
}) {
    return (
        <>
            <MenuItem
                onClick={(event) =>
                    onAction("settings", triggerCenter(event.currentTarget))
                }
            >
                <Settings aria-hidden="true" size={15} />
                Feed settings
            </MenuItem>
            {(feed?.sourceKind ?? sourceKind) === "web" ? (
                <MenuItem
                    onClick={(event) =>
                        onAction(
                            "selection",
                            triggerCenter(event.currentTarget),
                        )
                    }
                >
                    <MousePointer2 aria-hidden="true" size={15} />
                    Edit page selection
                </MenuItem>
            ) : null}
            <MenuItem
                onClick={(event) =>
                    onAction("rename", triggerCenter(event.currentTarget))
                }
            >
                <Edit3 aria-hidden="true" size={15} />
                Rename feed
            </MenuItem>
            <MenuItem
                onClick={(event) =>
                    onAction("move", triggerCenter(event.currentTarget))
                }
            >
                <Folder aria-hidden="true" size={15} />
                Move to folder
            </MenuItem>
            <MenuItem
                onClick={(event) =>
                    onAction("rule", triggerCenter(event.currentTarget))
                }
            >
                <ListFilter aria-hidden="true" size={15} />
                Create rule
            </MenuItem>
            <hr className="context-menu-separator" />
            <MenuItem
                className="danger-menu-item"
                onClick={(event) =>
                    onAction("unsubscribe", triggerCenter(event.currentTarget))
                }
            >
                <Trash2 aria-hidden="true" size={15} />
                Unsubscribe from feed
            </MenuItem>
        </>
    );
}

export function FolderActionMenuItems({
    onAction,
}: {
    onAction: (action: FolderManagementAction, origin: AnimationOrigin) => void;
}) {
    return (
        <>
            <MenuItem
                onClick={(event) =>
                    onAction("settings", triggerCenter(event.currentTarget))
                }
            >
                <Settings aria-hidden="true" size={15} />
                Folder settings
            </MenuItem>
            <MenuItem
                onClick={(event) =>
                    onAction("add-feed", triggerCenter(event.currentTarget))
                }
            >
                <Rss aria-hidden="true" size={15} />
                Add feed to folder
            </MenuItem>
            <MenuItem
                onClick={(event) =>
                    onAction("add-folder", triggerCenter(event.currentTarget))
                }
            >
                <FolderPlus aria-hidden="true" size={15} />
                Add subfolder
            </MenuItem>
            <MenuItem
                onClick={(event) =>
                    onAction("rule", triggerCenter(event.currentTarget))
                }
            >
                <ListFilter aria-hidden="true" size={15} />
                Create rule
            </MenuItem>
            <hr className="context-menu-separator" />
            <MenuItem
                className="danger-menu-item"
                onClick={(event) =>
                    onAction("delete", triggerCenter(event.currentTarget))
                }
            >
                <Trash2 aria-hidden="true" size={15} />
                Delete folder
            </MenuItem>
        </>
    );
}
