import type { ImportResult } from "../../shared/opml";
import type { Article } from "../../shared/types";
import { createStore } from "../platform/store.js";
import type { AnimationOrigin } from "../ui/motion";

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
    | { kind: "create-subfolder"; folderId: number }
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
    opmlReport: ImportResult | null;
    setOpmlReport: (report: ImportResult | null) => void;
    setNavOpen: (open: boolean) => void;
    setShortcutHelpOpen: (open: boolean, origin?: AnimationOrigin) => void;
    setManagementRequest: (request: ManagementRequest | null) => void;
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
        opmlReport: null,
        setOpmlReport: (opmlReport) => set({ opmlReport }),
        setNavOpen: (navOpen) => set({ navOpen }),
        setShortcutHelpOpen: (shortcutHelpOpen, shortcutHelpOrigin) =>
            set({ shortcutHelpOpen, shortcutHelpOrigin }),
        setManagementRequest: (managementRequest) => set({ managementRequest }),
    }));
}
