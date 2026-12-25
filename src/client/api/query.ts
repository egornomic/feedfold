import {
    hashKey,
    type InfiniteData,
    infiniteQueryOptions,
    QueryClient,
    type QueryFilters,
    type QueryKey,
    queryOptions,
    replaceEqualDeep,
} from "@tanstack/react-query";
import {
    type Article,
    type ArticlePage,
    type ArticleQuery,
    articleMatchesState,
} from "../../shared/types.js";
import type { YouTubeStatus } from "../../shared/youtube.js";
import { ApiError, api } from "../api/api.js";
import type { ReaderDataInvalidation } from "./api-client.js";
import { httpRequest } from "./http-request.js";

export function expiredArticlePage(error: unknown) {
    return (
        error instanceof Error &&
        "code" in error &&
        error.code === "snapshot_expired"
    );
}

export function createQueryClient() {
    return new QueryClient({
        defaultOptions: {
            queries: {
                staleTime: 30_000,
                retry: (failures, error) =>
                    failures < 3 &&
                    !expiredArticlePage(error) &&
                    !(error instanceof ApiError && error.status < 500),
                // IPC remains available when the computer has no network connection.
                networkMode: "always",
            },
            mutations: { retry: false, networkMode: "always" },
        },
    });
}

export const readerKeys = {
    all: ["reader"] as const,
    bootstrap: ["reader", "bootstrap"] as const,
    rules: ["reader", "rules"] as const,
    lists: ["reader", "articles"] as const,
    queue: ["reader", "queue"] as const,
    article: (id: number) => ["reader", "article", id] as const,
};
export const counterMutationKey = ["article-state"];

export const bootstrapQuery = (reader: Pick<typeof api, "bootstrap"> = api) =>
    queryOptions({
        queryKey: readerKeys.bootstrap,
        queryFn: ({ signal }) => reader.bootstrap(signal),
    });
export const rulesQuery = (reader: Pick<typeof api, "rules"> = api) =>
    queryOptions({
        queryKey: readerKeys.rules,
        queryFn: ({ signal }) => reader.rules(signal),
    });
export const articleQuery = (
    id: number,
    reader: Pick<typeof api, "article"> = api,
) =>
    queryOptions({
        queryKey: readerKeys.article(id),
        queryFn: ({ signal }) => reader.article(id, signal),
    });
export const xArticleMediaQuery = (articleId: number, postId: string) =>
    queryOptions({
        queryKey: ["article-media", articleId, "x", postId],
        queryFn: ({ signal }) => api.xArticleMedia(articleId, postId, signal),
    });
export const telegramArticleMediaQuery = (articleId: number) =>
    queryOptions({
        queryKey: ["article-media", articleId, "telegram"],
        queryFn: ({ signal }) => api.telegramArticleMedia(articleId, signal),
    });

export interface ArticleEdit {
    ids: Set<number>;
    change: ArticleStateChange;
}

export function pendingArticleEdits(client: QueryClient) {
    return client
        .getMutationCache()
        .findAll({ mutationKey: counterMutationKey, status: "pending" })
        .map(({ state }) => state.variables as ArticleEdit);
}

// Deliveries can push visible rows onto the next server page. For these
// rows, preserve just the fields edited during or pending at download time.
async function appendArticlePage(
    client: QueryClient,
    download: () => Promise<ArticlePage>,
) {
    const edits = pendingArticleEdits(client);
    const stop = client.getMutationCache().subscribe((event) => {
        if (
            event.type === "updated" &&
            event.action.type === "pending" &&
            event.mutation.options.mutationKey === counterMutationKey
        ) {
            edits.push(event.mutation.state.variables);
        }
    });
    const page = await download().finally(stop);
    if (!edits.length) {
        return page;
    }
    const queue = client.getQueryData<Article[]>(readerKeys.queue);
    const articles = page.articles.map((article) => {
        const changes = edits.filter(({ ids }) => ids.has(article.id));
        if (!changes.length) {
            return article;
        }
        const current = queue?.find((item) => item.id === article.id);
        if (!current) {
            return article;
        }
        const state: ArticleStateChange = {};
        for (const { change } of changes) {
            if (change.isRead !== undefined) {
                state.isRead = current.isRead;
            }
            if (change.isSaved !== undefined) {
                state.isSaved = current.isSaved;
            }
        }
        return withArticleState(article, state);
    });
    return { ...page, articles };
}

export const articlePagesQuery = (
    query: ArticleQuery,
    reader: Pick<typeof api, "articles"> = api,
) =>
    infiniteQueryOptions({
        queryKey: [...readerKeys.lists, query],
        initialPageParam: null as string | null,
        queryFn: async ({ client, queryKey, pageParam, signal }) => {
            const cached =
                client.getQueryData<InfiniteData<ArticlePage>>(queryKey);
            if (!pageParam) {
                const previousSnapshot = cached?.pages[0]?.snapshotId;
                return reader.articles(
                    previousSnapshot ? { ...query, previousSnapshot } : query,
                    signal,
                );
            }
            const download = () =>
                reader.articles({ cursor: pageParam }, signal);
            if (cached?.pages.at(-1)?.nextCursor !== pageParam) {
                // Refetching from the top uses an entirely new snapshot.
                return download();
            }
            return appendArticlePage(client, download);
        },
        getNextPageParam: (page) => page.nextCursor,
        structuralSharing: (previous, incoming) => {
            const current = previous as InfiniteData<ArticlePage> | undefined;
            const result = incoming as InfiniteData<ArticlePage>;
            // A next-page request carries a snapshot of the earlier pages.
            // Keep any read or saved changes made while it was in flight.
            if (current && result.pages.length === current.pages.length + 1) {
                return {
                    ...result,
                    pages: [...current.pages, ...result.pages.slice(-1)],
                };
            }
            return replaceEqualDeep(previous, incoming);
        },
    });

function patchOpenList(client: QueryClient, reason: ReaderDataInvalidation) {
    if (
        typeof reason === "string" ||
        client.isMutating({ mutationKey: counterMutationKey })
    ) {
        return;
    }
    const list = client.getQueryCache().find<InfiniteData<ArticlePage>>({
        queryKey: readerKeys.lists,
        exact: false,
        type: "active",
    });
    if (!list?.state.data || list.state.fetchStatus !== "idle") {
        return;
    }
    const { state, groupBy } = list.queryKey[2] as ArticleQuery;
    // Refetch if the change affects membership, or a previous local read
    // left room for another matching story in the loaded pages.
    if (
        groupBy ||
        (reason.state.isRead !== undefined &&
            (state === "unread" || state === "read")) ||
        (reason.state.isSaved !== undefined && state === "saved") ||
        list.state.data.pages.some((page) =>
            page.articles.some(
                (article) => !articleMatchesState(article, state),
            ),
        )
    ) {
        return;
    }
    updateCachedArticleStates(client, new Map([[reason.id, reason.state]]));
    return list;
}

export async function invalidateReader(
    client: QueryClient,
    reason: ReaderDataInvalidation = "change",
) {
    if (reason === "connected") {
        // Show initial results without interruption, then reconcile the gap before subscription.
        await Promise.all(
            client
                .getQueryCache()
                .findAll({ queryKey: readerKeys.all })
                .map(async (query) => {
                    await Promise.allSettled([query.promise]);
                    await client.invalidateQueries(
                        { queryKey: query.queryKey, exact: true },
                        { cancelRefetch: false },
                    );
                }),
        );
        return;
    }
    const patched = patchOpenList(client, reason);
    const filters: QueryFilters = {
        queryKey: readerKeys.all,
        predicate: (query) => query !== patched,
    };
    await client.cancelQueries(filters);
    await client.invalidateQueries(filters);
}

// Changing part of a response must not make an old feed look freshly downloaded.
export function patchReaderData<T>(
    client: QueryClient,
    key: QueryKey,
    update: (current: T) => T,
) {
    const query = client.getQueryCache().get<T>(hashKey(key));
    if (!query || query.state.data === undefined) {
        return;
    }
    const data = update(query.state.data);
    if (data === query.state.data) {
        return;
    }
    if (query.state.fetchStatus === "fetching") {
        // Keep the edit if a pending next-page download is cancelled.
        client.setQueryData<T>(key, data, {
            updatedAt: query.state.dataUpdatedAt,
        });
    } else {
        query.setState({ data });
    }
}

export type ArticleStateChange = Partial<Pick<Article, "isRead" | "isSaved">>;

function withArticleState(article: Article, change?: ArticleStateChange) {
    const isRead = change?.isRead ?? article.isRead;
    const isSaved = change?.isSaved ?? article.isSaved;
    return article.isRead === isRead && article.isSaved === isSaved
        ? article
        : { ...article, isRead, isSaved };
}

export function updateCachedArticleStates(
    client: QueryClient,
    changes: ReadonlyMap<number, ArticleStateChange>,
    previous?: Map<number, Article>,
) {
    updateCachedArticles(client, (article) => {
        const change = changes.get(article.id);
        if (!change) {
            return article;
        }
        if (previous && !previous.has(article.id)) {
            previous.set(article.id, article);
        }
        return withArticleState(article, change);
    });
}

export function invalidateArticleSummaries(
    client: QueryClient,
    promptIds: ReadonlySet<string | null>,
) {
    if (!promptIds.size) {
        return;
    }
    // A detail or list download started before the edit may still contain
    // a saved summary that the server just discarded.
    const downloads = client.getQueryCache().findAll({
        queryKey: readerKeys.all,
        predicate: ({ queryKey }) =>
            queryKey[1] === "article" || queryKey[1] === "articles",
    });
    const pending = downloads.filter(
        (query) => query.state.fetchStatus === "fetching",
    );
    for (const { queryKey } of pending) {
        void client.cancelQueries({ queryKey, exact: true });
    }
    updateCachedArticles(client, (article) =>
        article.aiSummary && promptIds.has(article.aiSummary.promptId)
            ? { ...article, aiSummary: null }
            : article,
    );
    for (const { queryKey } of pending) {
        void client.invalidateQueries({ queryKey, exact: true });
    }
}

function updateCachedArticles(
    client: QueryClient,
    update: (article: Article) => Article,
) {
    const updateArticles = (articles: Article[]) => {
        const next = articles.map(update);
        return next.some((article, index) => article !== articles[index])
            ? next
            : articles;
    };
    patchReaderData(client, readerKeys.queue, updateArticles);
    const updatePages = (data: InfiniteData<ArticlePage>) => {
        const pages = data.pages.map((page) => {
            const articles = updateArticles(page.articles);
            return articles === page.articles ? page : { ...page, articles };
        });
        return pages.some((page, index) => page !== data.pages[index])
            ? { ...data, pages }
            : data;
    };
    // Use the active queue first, then details, then the most recent list.
    const cache = client.getQueryCache();
    for (const { queryKey } of cache.findAll({
        queryKey: ["reader", "article"],
    })) {
        patchReaderData(client, queryKey, update);
    }
    for (const { queryKey } of cache
        .findAll({ queryKey: readerKeys.lists })
        .reverse()) {
        patchReaderData(client, queryKey, updatePages);
    }
}

export const youtubeQuery = (userId: string) =>
    queryOptions({
        queryKey: ["youtube", userId],
        queryFn: ({ signal }) =>
            httpRequest<YouTubeStatus>("/api/youtube", {
                headers: { "X-Feedfold-Account": userId },
                signal,
            }),
    });
