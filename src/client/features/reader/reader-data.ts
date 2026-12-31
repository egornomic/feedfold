import {
    type MutationFilters,
    type QueryClient,
    useIsMutating,
    useMutation,
    useMutationState,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { ApiInput } from "../../../shared/api/operations.js";
import type { Article, BootstrapData } from "../../../shared/types.js";
import { api } from "../../api/api.js";
import {
    type ArticleEdit,
    type ArticleStateChange,
    bootstrapQuery,
    counterMutationKey,
    invalidateReader,
    patchReaderData,
    readerKeys,
    rulesQuery,
    settingsMutationKey,
} from "../../api/query.js";
import { belongsToFeed, updateReaderArticleStates } from "./article-state.js";

export type ReaderDataMutations = Pick<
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
        select: ({ state }) => state.variables as ApiInput<"updateSettings">,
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

interface CounterMutation extends ArticleEdit {
    request: (ids: number[]) => Promise<unknown>;
}

type RefreshOutcome =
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

// An individual feed can load while another feed is updating. Combined
// views may include the changed articles and must wait for their new state.
export function counterMutationsForFeed(
    feedId?: number | null,
): MutationFilters {
    return {
        mutationKey: counterMutationKey,
        predicate: ({ state }) =>
            feedId == null ||
            (state.variables as ArticleEdit).articles.some((article) =>
                belongsToFeed(article, feedId),
            ),
    };
}

export function useReaderData() {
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
    const { mutateAsync: counterMutation } = useMutation({
        mutationKey: counterMutationKey,
        scope: { id: "article-state" },
        // The mutation scope serializes edits. Take the previous state when
        // this edit starts, after the preceding edit committed or rolled back.
        mutationFn: async ({ request, articles, change }: CounterMutation) => {
            const sidebar = { queryKey: readerKeys.bootstrap };
            let reload = client.isFetching(sidebar) > 0;
            if (reload) {
                await client.cancelQueries(sidebar);
            }
            const undo = updateReaderArticleStates(client, articles, change);
            try {
                return await request(articles.map(({ id }) => id));
            } catch (error) {
                undo();
                reload = true;
                throw error;
            } finally {
                if (reload) {
                    void client.invalidateQueries(sidebar);
                }
            }
        },
    });

    const data = useMemo(() => {
        const run = async <T>(
            request: () => Promise<T>,
            reconcile = true,
        ): Promise<T> => (await mutate({ request, reconcile })) as T;
        const mutations: ReaderDataMutations = {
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
            reload: () => invalidateReader(client),
            mutateBootstrap: (
                update: (current: BootstrapData) => BootstrapData,
            ) => {
                const snapshot = { queryKey: readerKeys.bootstrap };
                const interrupted = client.isFetching(snapshot) > 0;
                void client.cancelQueries(snapshot);
                patchReaderData(client, readerKeys.bootstrap, update);
                if (interrupted) {
                    void client.invalidateQueries(snapshot);
                }
            },
            runCounterMutation: <T>(
                articles: readonly Article[],
                request: (ids: number[]) => Promise<T>,
                change: ArticleStateChange,
            ) =>
                counterMutation({
                    articles,
                    change,
                    request,
                }) as Promise<T>,
            beginRefresh: async (feedIds?: number[]) => {
                const before = client.getQueryData<BootstrapData>(
                    readerKeys.bootstrap,
                );
                const scope = feedIds && new Set(feedIds);
                const previousSuccess = new Map(
                    before?.feeds
                        .filter(
                            (feed) =>
                                !feed.paused && (!scope || scope.has(feed.id)),
                        )
                        .map((feed) => [feed.id, feed.lastSuccessAt]),
                );
                const result = await run(() => api.refresh(feedIds), false);
                for (const id of result.refreshingFeedIds) {
                    if (!previousSuccess.has(id)) {
                        previousSuccess.set(id, null);
                    }
                }
                return {
                    result,
                    settled: waitForRefresh(client, previousSuccess),
                };
            },
        };
    }, [client, mutate, counterMutation]);

    return { data, bootstrap, rules, mutationRevision };
}

export type ReaderData = ReturnType<typeof useReaderData>["data"];
