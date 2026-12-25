import {
    type MutationFilters,
    type Query,
    type QueryClient,
    type QueryKey,
    useIsMutating,
    useMutation,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type {
    Article,
    ArticleQuery,
    BootstrapData,
} from "../../../shared/types.js";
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
} from "../../api/query.js";
import { updateReaderArticleStates } from "./article-state.js";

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

interface CounterMutation extends ArticleEdit {
    feedIds: Set<number | null>;
    request: () => Promise<unknown>;
    rollback: (() => void) | undefined;
    interrupted: QueryKey[];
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
            (state.variables as CounterMutation).feedIds.has(feedId),
    };
}

export function useReaderData() {
    const client = useQueryClient();
    const [mutationRevision, setMutationRevision] = useState(0);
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
                void invalidateReader(client, reason);
            }),
        [client],
    );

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
        mutationFn: async ({ request, rollback }: CounterMutation) => {
            try {
                return await request();
            } catch (error) {
                rollback?.();
                throw error;
            }
        },
        onSettled: (_data, error, { interrupted }) => {
            for (const queryKey of interrupted) {
                void client.invalidateQueries({ queryKey, exact: true });
            }
            if (error) {
                void client.invalidateQueries({
                    queryKey: readerKeys.bootstrap,
                });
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
            runCounterMutation: async <T>(
                articles: readonly Pick<
                    Article,
                    "id" | "feedId" | "memberships"
                >[],
                request: (ids: number[]) => Promise<T>,
                change: ArticleStateChange,
                keepDownload = false,
            ): Promise<T> => {
                const feedIds = new Set(
                    articles.flatMap(
                        (article) =>
                            article.memberships?.map(
                                ({ feedId }) => feedId,
                            ) ?? [article.feedId],
                    ),
                );
                const ids = new Set(articles.map((article) => article.id));
                const optimistic = () =>
                    updateReaderArticleStates(
                        client,
                        new Map(Array.from(ids, (id) => [id, change])),
                    );
                // Appending a page preserves the current pages. Let that
                // download and unrelated article preloads finish.
                const replaced = (query: Query) => {
                    if (query.queryKey[1] === "articles") {
                        const { feedId } = query.queryKey[2] as ArticleQuery;
                        return (
                            (feedId === undefined || feedIds.has(feedId)) &&
                            query.state.fetchMeta?.fetchMore?.direction !==
                                "forward"
                        );
                    }
                    return (
                        query.queryKey[1] !== "article" ||
                        (!keepDownload && ids.has(query.queryKey[2] as number))
                    );
                };
                const interrupted = client
                    .getQueryCache()
                    .findAll({
                        queryKey: readerKeys.all,
                        fetchStatus: "fetching",
                        predicate: replaced,
                    })
                    .map((query) => query.queryKey);
                // Cancel stale deliveries before applying the immediate article and count changes.
                const cancelled = client.cancelQueries({
                    queryKey: readerKeys.all,
                    predicate: replaced,
                });
                const queued =
                    client.isMutating({ mutationKey: counterMutationKey }) > 0;
                let rollback = queued ? undefined : optimistic();
                return (await counterMutation({
                    ids,
                    change,
                    feedIds,
                    request: async () => {
                        await cancelled;
                        // A queued action starts from the preceding action's
                        // committed or restored state.
                        if (queued) {
                            rollback = optimistic();
                        }
                        return request([...ids]);
                    },
                    rollback: () => rollback?.(),
                    interrupted,
                })) as T;
            },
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
