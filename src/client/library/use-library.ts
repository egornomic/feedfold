import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api/api.js";
import { counterMutationKey } from "./article-edits.js";
import { rulePreviewKey } from "./cache.js";
import { invalidateReader } from "./invalidation.js";
import { bootstrapQuery, rulesQuery } from "./queries.js";

export function useLibraryOverview() {
    const client = useQueryClient();
    const [deliveryPending, setDeliveryPending] = useState(false);
    const changingCounters =
        useIsMutating({ mutationKey: counterMutationKey }) > 0;
    const bootstrap = useQuery({
        ...bootstrapQuery(),
        enabled: !changingCounters,
        refetchInterval: (query) =>
            query.state.data?.feeds.some((feed) => feed.refreshing)
                ? 1_000
                : false,
    });
    useEffect(
        () =>
            api.subscribeReaderDataInvalidations((reason) => {
                // Only library changes affect the draft. A read or saved flag
                // leaves the matching articles unchanged.
                if (typeof reason === "string") {
                    const previews = { queryKey: rulePreviewKey };
                    void client
                        .cancelQueries(previews)
                        .then(() => client.invalidateQueries(previews));
                }
                // Let the reader pause affected queries first. An unrelated
                // feed stays enabled while this edit is in progress.
                if (client.isMutating({ mutationKey: counterMutationKey })) {
                    setDeliveryPending(true);
                    return;
                }
                void invalidateReader(client, reason);
            }),
        [client],
    );

    useEffect(() => {
        if (deliveryPending) {
            setDeliveryPending(false);
            void invalidateReader(client);
        }
    }, [client, deliveryPending]);

    return { bootstrap, changingCounters };
}

export function useLibrary() {
    const { bootstrap, changingCounters } = useLibraryOverview();
    const rules = useQuery({
        ...rulesQuery(),
        enabled: !changingCounters,
    });

    return { bootstrap, rules };
}
