import {
    hashKey,
    type InfiniteData,
    infiniteQueryOptions,
    QueryClient,
    type QueryKey,
    queryOptions,
    replaceEqualDeep,
} from "@tanstack/react-query";
import type { Article, ArticlePage, ArticleQuery } from "../../shared/types.js";
import type { YouTubeStatus } from "../../shared/youtube.js";
import { ApiError, api } from "../api/api.js";
import type { ReaderDataInvalidation } from "./api-client.js";
import { httpRequest } from "./http-request.js";

export function createQueryClient() {
    return new QueryClient({
        defaultOptions: {
            queries: {
                staleTime: 30_000,
                retry: (failures, error) =>
                    failures < 3 &&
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
export const articlePagesQuery = (
    query: ArticleQuery,
    reader: Pick<typeof api, "articles"> = api,
) =>
    infiniteQueryOptions({
        queryKey: [...readerKeys.lists, query],
        initialPageParam: null as string | null,
        queryFn: ({ pageParam, signal }) => {
            const { anchorId, ...rest } = query;
            return reader.articles(
                pageParam ? { ...rest, cursor: pageParam } : query,
                signal,
            );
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
    await client.cancelQueries({ queryKey: readerKeys.all });
    await client.invalidateQueries({ queryKey: readerKeys.all });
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

export function updateCachedArticleStates(
    client: QueryClient,
    changes: ReadonlyMap<number, Partial<Pick<Article, "isRead" | "isSaved">>>,
) {
    const update = (article: Article) => {
        const change = changes.get(article.id);
        if (
            !change ||
            ((change.isRead === undefined ||
                change.isRead === article.isRead) &&
                (change.isSaved === undefined ||
                    change.isSaved === article.isSaved))
        ) {
            return article;
        }
        return { ...article, ...change };
    };
    updateCachedArticles(client, update, changes.keys());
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
    updateCachedArticles(
        client,
        (article) =>
            article.aiSummary && promptIds.has(article.aiSummary.promptId)
                ? { ...article, aiSummary: null }
                : article,
        downloads.flatMap(({ queryKey }) =>
            queryKey[1] === "article" ? [queryKey[2] as number] : [],
        ),
    );
    for (const { queryKey } of pending) {
        void client.invalidateQueries({ queryKey, exact: true });
    }
}

function updateCachedArticles(
    client: QueryClient,
    update: (article: Article) => Article,
    detailIds: Iterable<number>,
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
    for (const { queryKey } of client
        .getQueryCache()
        .findAll({ queryKey: readerKeys.lists })) {
        patchReaderData(client, queryKey, updatePages);
    }
    for (const id of detailIds) {
        patchReaderData(client, readerKeys.article(id), update);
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
