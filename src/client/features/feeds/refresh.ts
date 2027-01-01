import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { toast } from "sonner";
import type { ReaderScope } from "../../../shared/app-routes.js";
import type { BootstrapData } from "../../../shared/types.js";
import { errorMessage } from "../../api/api-contract.js";
import { readerKeys } from "../../library/queries.js";
import { beginRefresh, type RefreshOutcome } from "../../library/refresh.js";

function resultMessage(result: RefreshOutcome) {
    if (result.kind === "cancelled") {
        return null;
    }
    if (result.kind === "unconfirmed") {
        return "Could not confirm the refresh. Check your connection and try again.";
    }
    const { refreshed, total } = result;
    if (!total) {
        return "No active feeds to refresh";
    }
    if (refreshed === total) {
        return total === 1 ? "Feed refreshed" : "Feeds refreshed";
    }
    return total === 1
        ? "Could not refresh the feed. Check Feed settings."
        : `Refreshed ${refreshed} of ${total} feeds`;
}

export function useRefreshFeeds() {
    const client = useQueryClient();
    return useCallback(
        async (target: ReaderScope) => {
            const library = client.getQueryData<BootstrapData>(
                readerKeys.bootstrap,
            );
            if (!library?.capabilities.manualRefresh) {
                return;
            }
            try {
                const {
                    result: { requested },
                    settled,
                } = await beginRefresh(client, library, target);
                const progress = requested
                    ? {
                          id: toast(
                              `Refreshing ${requested} ${requested === 1 ? "feed" : "feeds"}`,
                          ),
                      }
                    : {};
                const message = resultMessage(await settled);
                if (message) {
                    toast(message, progress);
                }
            } catch (error) {
                toast(`Could not refresh feeds: ${errorMessage(error)}`);
            }
        },
        [client],
    );
}
