import type { Article, Feed, Folder } from "../../shared/types";
import { createStore } from "../platform/store.js";
import type { AnimationOrigin } from "../ui/motion";

export type FeedManagementAction =
    "settings" | "selection" | "rename" | "move" | "rule" | "unsubscribe";

export type FolderManagementAction =
    "settings" | "add-feed" | "add-folder" | "rule" | "delete";

export type FeedActionHandler<T> = (
    feed: T,
    action: FeedManagementAction,
    origin: AnimationOrigin,
) => void;
export type FolderActionHandler<T> = (
    folder: T,
    action: FolderManagementAction,
    origin: AnimationOrigin,
) => void;

export type ManagementRequest = (
    | { kind: "feed-settings"; feedId: number }
    | { kind: "web-feed-selection"; feedId: number }
    | { kind: "rename-feed"; feedId: number }
    | { kind: "move-feed"; feedId: number }
    | { kind: "create-feed-rule"; feedId: number }
    | {
          kind: "create-content-rule";
          sourceLine: string;
          article: Article;
          pattern: string;
          full: boolean;
      }
    | { kind: "unsubscribe-feed"; feedId: number }
    | { kind: "create-folder" }
    | { kind: "folder-settings"; folderId: number }
    | { kind: "delete-folder"; folderId: number }
    | { kind: "add-feed-to-folder"; folderId: number }
    | { kind: "add-folder"; parentId: number }
    | { kind: "create-folder-rule"; folderId: number }
) & { origin?: AnimationOrigin };

interface InterfaceState {
    navOpen: boolean;
    jumpOpen: boolean;
    setJumpOpen: (open: boolean) => void;
    searchOpen: boolean;
    setSearchOpen: (open: boolean) => void;
    shortcutHelpOpen: boolean;
    shortcutHelpOrigin: AnimationOrigin | undefined;
    managementRequest: ManagementRequest | null;
    setNavOpen: (open: boolean) => void;
    setShortcutHelpOpen: (open: boolean, origin?: AnimationOrigin) => void;
    setManagementRequest: (request: ManagementRequest | null) => void;
    openFeedManagement: FeedActionHandler<Pick<Feed, "id">>;
    openFolderManagement: FolderActionHandler<Pick<Folder, "id">>;
}

export function createInterfaceStore() {
    return createStore<InterfaceState>((set) => ({
        navOpen: false,
        jumpOpen: false,
        setJumpOpen: (jumpOpen) => set({ jumpOpen }),
        searchOpen: false,
        setSearchOpen: (searchOpen) => set({ searchOpen }),
        shortcutHelpOpen: false,
        shortcutHelpOrigin: undefined,
        managementRequest: null,
        setNavOpen: (navOpen) => set({ navOpen }),
        setShortcutHelpOpen: (shortcutHelpOpen, shortcutHelpOrigin) =>
            set({ shortcutHelpOpen, shortcutHelpOrigin }),
        setManagementRequest: (managementRequest) => set({ managementRequest }),
        openFeedManagement: (feed, action, origin) => {
            const kinds = {
                settings: "feed-settings",
                selection: "web-feed-selection",
                rename: "rename-feed",
                move: "move-feed",
                rule: "create-feed-rule",
                unsubscribe: "unsubscribe-feed",
            } as const;
            set({
                managementRequest: {
                    kind: kinds[action],
                    feedId: feed.id,
                    origin,
                },
            });
        },
        openFolderManagement: (folder, action, origin) => {
            if (action === "add-folder") {
                set({
                    managementRequest: {
                        kind: "add-folder",
                        parentId: folder.id,
                        origin,
                    },
                });
                return;
            }
            const kinds = {
                settings: "folder-settings",
                "add-feed": "add-feed-to-folder",
                rule: "create-folder-rule",
                delete: "delete-folder",
            } as const;
            set({
                managementRequest: {
                    kind: kinds[action],
                    folderId: folder.id,
                    origin,
                },
            });
        },
    }));
}
