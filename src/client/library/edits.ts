import type { QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { assert } from "../../shared/assert.js";
import { api } from "../api/api.js";
import { invalidateReader } from "./queries.js";

type LibraryEdits = Pick<
    typeof api,
    | "createFeed"
    | "importOpml"
    | "updateFeed"
    | "deleteFeed"
    | "updateWebFeedSelection"
    | "createFolder"
    | "updateFolder"
    | "deleteFolder"
    | "createRule"
    | "updateRule"
    | "deleteRule"
>;

// Setup and the reader write to the same cache. Only the reader keeps an
// open queue, which needs a new order after membership or ordering changes.
export function libraryEdits(
    client: QueryClient,
    reconcileQueue?: () => void,
): LibraryEdits {
    async function save<T>(request: Promise<T>, reorder = true) {
        const result = await request;
        await invalidateReader(client);
        if (reorder) {
            reconcileQueue?.();
        }
        return result;
    }

    return {
        createFeed: (input) => save(api.createFeed(input)),
        importOpml: (file) => save(api.importOpml(file)),
        updateFeed: (id, input) =>
            save(
                api.updateFeed(id, input),
                input.folderId !== undefined ||
                    input.feedUrl !== undefined ||
                    input.sortDirection !== undefined,
            ),
        deleteFeed: (id) => save(api.deleteFeed(id)),
        updateWebFeedSelection: (id, config) =>
            save(api.updateWebFeedSelection(id, config)),
        createFolder: (input) => save(api.createFolder(input)),
        updateFolder: (id, input) => save(api.updateFolder(id, input)),
        deleteFolder: (id) => save(api.deleteFolder(id)),
        createRule: (input) => save(api.createRule(input)),
        updateRule: (id, input) => save(api.updateRule(id, input)),
        deleteRule: (id) => save(api.deleteRule(id)),
    };
}

export const LibraryEditsContext = createContext<LibraryEdits | null>(null);

export function useLibraryEdits() {
    const edits = useContext(LibraryEditsContext);
    assert(edits, "Library edits need an open reader");
    return edits;
}
