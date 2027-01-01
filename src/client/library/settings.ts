import {
    type MutationFunctionContext,
    type QueryClient,
    useMutationState,
} from "@tanstack/react-query";
import { useMemo } from "react";
import type { ApiInput } from "../../shared/api/operations.js";
import type { AppSettings, BootstrapData } from "../../shared/types.js";
import { api } from "../api/api.js";
import { patchReaderData, readerKeys } from "./cache.js";

type Change = ApiInput<"updateSettings">;

export function readingDefaultsChanged(
    before: AppSettings,
    after: AppSettings,
) {
    return (
        before.ordering !== after.ordering ||
        before.sortDirection !== after.sortDirection ||
        before.groupRelatedArticles !== after.groupRelatedArticles
    );
}

// An earlier delivery must not overwrite the result of a settings change.
export function applySavedSettings(
    client: QueryClient,
    saved: Pick<BootstrapData, "settings"> | Pick<BootstrapData, "aiSettings">,
) {
    const snapshot = { queryKey: readerKeys.bootstrap };
    const interrupted = client.isFetching(snapshot) > 0;
    void client.cancelQueries(snapshot);
    patchReaderData<BootstrapData>(client, readerKeys.bootstrap, (current) => ({
        ...current,
        ...saved,
    }));
    if (interrupted) {
        void client.invalidateQueries(snapshot);
    }
}

// Each response includes all settings. Write changes from the different tabs in order.
export const settingsMutation = {
    scope: { id: "settings" },
    mutationFn: async (change: Change, { client }: MutationFunctionContext) => {
        const settings = await api.updateSettings(change);
        const current = client.getQueryData<BootstrapData>(
            readerKeys.bootstrap,
        );
        applySavedSettings(client, { settings });
        // Other devices already refresh their lists on the server event.
        if (current && readingDefaultsChanged(current.settings, settings)) {
            void client.invalidateQueries({ queryKey: readerKeys.lists });
        }
        return settings;
    },
};
export const settingsMutationKey = (userId: string) => ["settings", userId];

// Keep the reader and Settings in sync even if the user goes back before
// a save finishes. The language form owns its draft until the server confirms.
export function usePendingSettings(
    userId: string,
    saved: BootstrapData | null,
) {
    const pending = useMutationState({
        filters: {
            mutationKey: settingsMutationKey(userId),
            status: "pending",
        },
        select: ({ state }) => state.variables as Change,
    });
    const bootstrap = useMemo(() => {
        if (!saved || !pending.length) {
            return saved;
        }
        const settings = { ...saved.settings };
        for (const change of pending) {
            if (change.translationLanguage === undefined) {
                Object.assign(settings, change);
            }
        }
        return { ...saved, settings };
    }, [saved, pending]);
    return { bootstrap, pendingSettings: pending };
}
