import type { QueryClient } from "@tanstack/react-query";
import type { ReaderScope } from "../../shared/app-routes.js";
import { folderBranchIds } from "../../shared/folder-tree.js";
import type { BootstrapData } from "../../shared/types.js";
import { api } from "../api/api.js";
import { readerKeys } from "./cache.js";
import { invalidateReader } from "./invalidation.js";

export function refreshFeedIds(
    bootstrap: BootstrapData,
    target: ReaderScope,
): number[] | undefined {
    if (target.scope === "feed") {
        return [target.scopeId];
    }
    if (target.scope === "all") {
        return undefined;
    }
    const folderIds = folderBranchIds(target.scopeId, bootstrap.folders);
    return bootstrap.feeds
        .filter(
            (feed) =>
                !feed.paused &&
                feed.folderId !== null &&
                folderIds.has(feed.folderId),
        )
        .map((feed) => feed.id);
}

export type RefreshOutcome =
    | { kind: "cancelled" }
    | { kind: "unconfirmed" }
    | { kind: "finished"; refreshed: number; total: number };

function waitForRefresh(
    client: QueryClient,
    previousSuccess: ReadonlyMap<number, string | null>,
): Promise<RefreshOutcome> {
    return new Promise((resolve) => {
        function check() {
            const state = client.getQueryState<BootstrapData>(
                readerKeys.bootstrap,
            );
            if (!state) {
                unsubscribe();
                resolve({ kind: "cancelled" });
                return;
            }
            if (state.fetchStatus !== "idle") {
                return;
            }
            if (state.status === "error") {
                unsubscribe();
                resolve({ kind: "unconfirmed" });
                return;
            }
            if (state.isInvalidated || !state.data) {
                return;
            }
            const feeds = state.data.feeds.filter((feed) =>
                previousSuccess.has(feed.id),
            );
            if (feeds.some((feed) => feed.refreshing)) {
                return;
            }
            // A publisher can defer the request without reporting a failure.
            const refreshed = feeds.filter(
                (feed) =>
                    !feed.deliveryError &&
                    !feed.lastErrorKind &&
                    feed.lastSuccessAt !== null &&
                    feed.lastSuccessAt !== previousSuccess.get(feed.id),
            ).length;
            unsubscribe();
            resolve({ kind: "finished", refreshed, total: feeds.length });
        }
        const unsubscribe = client.getQueryCache().subscribe(check);
        check();
    });
}

export async function beginRefresh(
    client: QueryClient,
    before: BootstrapData,
    target: ReaderScope,
) {
    const feedIds = refreshFeedIds(before, target);
    const scope = feedIds && new Set(feedIds);
    const previousSuccess = new Map(
        before.feeds
            .filter((feed) => !feed.paused && (!scope || scope.has(feed.id)))
            .map((feed) => [feed.id, feed.lastSuccessAt]),
    );
    const result = await api.refresh(feedIds);
    await invalidateReader(client);
    for (const id of result.refreshingFeedIds) {
        if (!previousSuccess.has(id)) {
            previousSuccess.set(id, null);
        }
    }
    return {
        result,
        settled: waitForRefresh(client, previousSuccess),
    };
}
