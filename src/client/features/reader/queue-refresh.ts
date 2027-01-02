import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ReaderRoute } from "../../../shared/app-routes";
import { folderBranchIds } from "../../../shared/folder-tree";
import { folderPreferences } from "../../../shared/reading/ordering";
import type { BootstrapData } from "../../../shared/types";
import { readerKeys } from "../../library/cache";
import { readingDefaultsChanged } from "../../library/settings";

// A feed can inherit its direction from any ancestor. A rename, a new
// unread count or a delivery must leave the current reading sequence alone.
function reorderedSubscriptions(before: BootstrapData, after: BootstrapData) {
    const oldOrder = folderPreferences(before.settings, before.folders);
    const newOrder = folderPreferences(after.settings, after.folders);
    const folders = new Set<number>();
    for (const { id } of after.folders) {
        const previous = oldOrder(id);
        const next = newOrder(id);
        if (
            previous.ordering !== next.ordering ||
            previous.sortDirection !== next.sortDirection
        ) {
            folders.add(id);
        }
    }
    const prior = new Map(before.feeds.map((feed) => [feed.id, feed]));
    const feeds = after.feeds.filter((feed) => {
        const previous = prior.get(feed.id);
        return (
            previous &&
            (previous.sortDirection !== feed.sortDirection ||
                previous.folderId !== feed.folderId ||
                (feed.folderId !== null && folders.has(feed.folderId)))
        );
    });
    return { folders, feeds };
}

function affectsList(
    { state, scope, scopeId }: ReaderRoute,
    library: BootstrapData,
    { feeds, folders }: ReturnType<typeof reorderedSubscriptions>,
) {
    if (state === "saved") {
        return false;
    }
    switch (scope) {
        case "all":
            return feeds.length > 0;
        case "feed":
            return feeds.some((feed) => feed.id === scopeId);
        case "folder": {
            const branch = folderBranchIds(scopeId, library.folders);
            return (
                folders.has(scopeId) ||
                feeds.some(
                    (feed) =>
                        feed.folderId !== null && branch.has(feed.folderId),
                )
            );
        }
    }
}

export function useQueueRefresh(
    library: BootstrapData | null,
    route: ReaderRoute,
) {
    const client = useQueryClient();
    const [reconciliationRevision, reconcile] = useReducer(
        (revision: number) => revision + 1,
        0,
    );
    const loadArticles = useCallback(async () => {
        await client.invalidateQueries({ queryKey: readerKeys.lists });
        reconcile();
    }, [client]);
    const previous = useRef(library);
    useEffect(() => {
        const before = previous.current;
        previous.current = library;
        if (!before || !library || before === library) {
            return;
        }
        const defaults = readingDefaultsChanged(
            before.settings,
            library.settings,
        );
        const changed = reorderedSubscriptions(before, library);
        if (!defaults && !changed.feeds.length && !changed.folders.size) {
            return;
        }
        // Opening a cached list would preserve its old order even after
        // the next download. Active lists already have a refresh in flight.
        void client.resetQueries({
            queryKey: readerKeys.lists,
            type: "inactive",
        });
        if (defaults || affectsList(route, library, changed)) {
            reconcile();
        }
    }, [client, library, route]);
    return { reconciliationRevision, reconcile, loadArticles };
}
