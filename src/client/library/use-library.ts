import {
    useIsMutating,
    useMutation,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/api.js";
import { counterMutationKey } from "./article-edits.js";
import {
    bootstrapQuery,
    invalidateReader,
    readerKeys,
    rulesQuery,
} from "./queries.js";

export type LibraryMutations = Pick<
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

export function useLibrary() {
    const client = useQueryClient();
    const [mutationRevision, setMutationRevision] = useState(0);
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
    const rules = useQuery({
        ...rulesQuery(),
        enabled: !changingCounters,
    });

    useEffect(
        () =>
            api.subscribeReaderDataInvalidations((reason) => {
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

    const { mutateAsync: mutate } = useMutation({
        mutationFn: ({
            request,
        }: {
            request: () => Promise<unknown>;
            reconcile: boolean;
        }) => request(),
        onSuccess: async (_result, { reconcile }) => {
            await invalidateReader(client);
            if (reconcile) {
                setMutationRevision((revision) => revision + 1);
            }
        },
    });
    const data = useMemo(() => {
        const run = async <T>(
            request: () => Promise<T>,
            reconcile = true,
        ): Promise<T> => (await mutate({ request, reconcile })) as T;
        const mutations: LibraryMutations = {
            createFeed: (...args) => run(() => api.createFeed(...args)),
            importOpml: (...args) => run(() => api.importOpml(...args)),
            updateFeed: (id, input) =>
                run(
                    () => api.updateFeed(id, input),
                    input.folderId !== undefined ||
                        input.feedUrl !== undefined ||
                        input.sortDirection !== undefined,
                ),
            deleteFeed: (...args) => run(() => api.deleteFeed(...args)),
            updateWebFeedSelection: (...args) =>
                run(() => api.updateWebFeedSelection(...args)),
            createFolder: (...args) => run(() => api.createFolder(...args)),
            updateFolder: (...args) => run(() => api.updateFolder(...args)),
            deleteFolder: (...args) => run(() => api.deleteFolder(...args)),
            createRule: (...args) => run(() => api.createRule(...args)),
            updateRule: (...args) => run(() => api.updateRule(...args)),
            deleteRule: (...args) => run(() => api.deleteRule(...args)),
        };
        return {
            ...mutations,
            loadBootstrap: () =>
                client.invalidateQueries({ queryKey: readerKeys.bootstrap }),
        };
    }, [client, mutate]);

    return { data, bootstrap, rules, mutationRevision };
}
