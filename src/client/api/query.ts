import {
    hashKey,
    type InfiniteData,
    infiniteQueryOptions,
    QueryClient,
    type QueryFilters,
    type QueryKey,
    queryOptions,
    skipToken,
} from "@tanstack/react-query";
import {
    type Article,
    type ArticlePage,
    type ArticleQuery,
    articleMatchesState,
    groupsByFeed,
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
    const client = new QueryClient({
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
    // Several overlapping lists can expire together. Sweep the library once,
    // after their removal and any outstanding page downloads have finished.
    let expired = false;
    let cleanup: ReturnType<typeof setTimeout>;
    client.getQueryCache().subscribe(({ type, query }) => {
        expired ||= type === "removed" && query.queryKey[0] === "reader";
        if (!expired) {
            return;
        }
        clearTimeout(cleanup);
        cleanup = setTimeout(() => {
            if (!client.isFetching({ queryKey: readerKeys.lists })) {
                expired = false;
                client.getQueryData<ArticleLibrary>(readerKeys.states)?.prune();
            }
        }, 0);
    });
    return client;
}

export const readerKeys = {
    all: ["reader"] as const,
    bootstrap: ["reader", "bootstrap"] as const,
    rules: ["reader", "rules"] as const,
    lists: ["reader", "articles"] as const,
    queue: ["reader", "queue"] as const,
    states: ["reader", "states"] as const,
    details: ["reader", "article"] as const,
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
        queryFn: ({ client, signal }) =>
            articleLibrary(client).receive(signal, reader.article(id, signal)),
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

export type ArticleStateChange = Partial<Pick<Article, "isRead" | "isSaved">>;

export interface ArticleEdit {
    articles: readonly Article[];
    change: ArticleStateChange;
}

// Several shortcuts can be waiting for the same article. The last choice
// for each field is the one the next shortcut or download must respect.
export function pendingArticleEdits(client: QueryClient) {
    const edits = new Map<number, ArticleStateChange>();
    const pending = client.getMutationCache().findAll({
        mutationKey: counterMutationKey,
        status: "pending",
    });
    for (const { state } of pending) {
        const { articles, change } = state.variables as ArticleEdit;
        for (const { id } of articles) {
            edits.set(id, { ...edits.get(id), ...change });
        }
    }
    return edits;
}

interface ArticleStatus extends Pick<Article, "isRead" | "isSaved"> {
    readVersion: number;
    savedVersion: number;
}

// Each account has one set of read and saved flags. The queue is a projection
// for display. Cached pages and prepared bodies are immutable server responses.
class ArticleLibrary {
    private readonly states = new Map<number, ArticleStatus>();
    private version = 0;

    constructor(private readonly client: QueryClient) {}

    current = (article: Article): Article => {
        const state = this.states.get(article.id);
        return !state ||
            (state.isRead === article.isRead &&
                state.isSaved === article.isSaved)
            ? article
            : { ...article, isRead: state.isRead, isSaved: state.isSaved };
    };

    // The two fields may be edited independently while a page is in flight.
    // A response can populate only fields that were settled when it started.
    private merge(
        id: number,
        change: ArticleStateChange,
        version: number,
        pending?: ArticleStateChange,
    ) {
        const current = this.states.get(id);
        if (!current) {
            if (change.isRead !== undefined && change.isSaved !== undefined) {
                this.states.set(id, {
                    isRead: change.isRead,
                    isSaved: change.isSaved,
                    readVersion: version,
                    savedVersion: version,
                });
            }
            return;
        }
        for (const field of ["isRead", "isSaved"] as const) {
            const value = change[field];
            const stamp = field === "isRead" ? "readVersion" : "savedVersion";
            if (
                value === undefined ||
                version < current[stamp] ||
                pending?.[field] !== undefined
            ) {
                continue;
            }
            current[field] = value;
            current[stamp] = version;
        }
    }

    // Keep flags for the open queue and for every cached list or detail that
    // can still be reopened. A removed list may share rows with another one.
    prune() {
        const unused = new Set(this.states.keys());
        const retain = (article: Article) => unused.delete(article.id);
        this.client.getQueryData<Article[]>(readerKeys.queue)?.forEach(retain);
        const lists = this.client.getQueriesData<InfiniteData<ArticlePage>>({
            queryKey: readerKeys.lists,
        });
        for (const [, data] of lists) {
            for (const page of data?.pages ?? []) {
                page.articles.forEach(retain);
            }
        }
        for (const [key] of this.client.getQueriesData({
            queryKey: readerKeys.details,
        })) {
            unused.delete(key[2] as number);
        }
        for (const id of unused) {
            this.states.delete(id);
        }
    }

    change(changes: ReadonlyMap<number, ArticleStateChange>) {
        const version = ++this.version;
        for (const [id, change] of changes) {
            this.merge(id, change, version);
        }
        patchReaderData<Article[]>(this.client, readerKeys.queue, (rows) =>
            rows.map(this.current),
        );
    }

    async receive<T extends Article | ArticlePage>(
        signal: AbortSignal,
        response: Promise<T>,
    ) {
        const version = ++this.version;
        const pending = pendingArticleEdits(this.client);
        const result = await response;
        if (signal.aborted) {
            return result;
        }
        // The queue applies all pages together once the download finishes.
        const data: Article | ArticlePage = result;
        for (const article of "articles" in data ? data.articles : [data]) {
            this.merge(article.id, article, version, pending.get(article.id));
        }
        return result;
    }
}

export const libraryQuery = (client: QueryClient) =>
    queryOptions<ArticleLibrary>({
        queryKey: readerKeys.states,
        queryFn: skipToken,
        initialData: () => new ArticleLibrary(client),
    });

export function articleLibrary(client: QueryClient) {
    const current = client.getQueryData<ArticleLibrary>(readerKeys.states);
    if (current) {
        return current;
    }
    const library = new ArticleLibrary(client);
    client.setQueryData(readerKeys.states, library);
    return library;
}

export const articlePagesQuery = (
    query: ArticleQuery,
    reader: Pick<typeof api, "articles"> = api,
) =>
    infiniteQueryOptions({
        queryKey: [...readerKeys.lists, query],
        initialPageParam: null as string | null,
        queryFn: ({ client, queryKey, pageParam, signal }) => {
            const previousSnapshot =
                client.getQueryData<InfiniteData<ArticlePage>>(queryKey)
                    ?.pages[0]?.snapshotId;
            const request = pageParam
                ? { cursor: pageParam }
                : previousSnapshot
                  ? { ...query, previousSnapshot }
                  : query;
            return articleLibrary(client).receive(
                signal,
                reader.articles(request, signal),
            );
        },
        getNextPageParam: (page) => page.nextCursor,
    });

function patchOpenList(client: QueryClient, reason: ReaderDataInvalidation) {
    if (typeof reason === "string") {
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
    const query = list.queryKey[2] as ArticleQuery;
    const { state } = query;
    const library = articleLibrary(client);
    // Refetch if the change affects membership, or a previous local read
    // left room for another matching story in the loaded pages.
    if (
        groupsByFeed(query) ||
        (reason.state.isRead !== undefined &&
            (state === "unread" || state === "read")) ||
        (reason.state.isSaved !== undefined && state === "saved") ||
        list.state.data.pages.some((page) =>
            page.articles.some(
                (article) =>
                    !articleMatchesState(library.current(article), state),
            ),
        )
    ) {
        return;
    }
    library.change(new Map([[reason.id, reason.state]]));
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
    if (data !== query.state.data) {
        query.setState({ data });
    }
}

export function invalidateArticleSummaries(
    client: QueryClient,
    promptIds: ReadonlySet<string | null>,
) {
    if (!promptIds.size) {
        return;
    }
    const clear = (article: Article) =>
        article.aiSummary && promptIds.has(article.aiSummary.promptId)
            ? { ...article, aiSummary: null }
            : article;
    patchReaderData<Article[]>(client, readerKeys.queue, (rows) =>
        rows.map(clear),
    );
    // A download that started before the settings change can include a
    // summary that the server discarded. Restart only those in progress.
    for (const { queryKey, state } of client
        .getQueryCache()
        .findAll({ queryKey: readerKeys.all })) {
        if (queryKey[1] !== "article" && queryKey[1] !== "articles") {
            continue;
        }
        const pending = state.fetchStatus === "fetching";
        const request = { queryKey, exact: true };
        if (pending) {
            void client.cancelQueries(request);
        }
        if (queryKey[1] === "article") {
            patchReaderData(client, queryKey, clear);
        } else {
            patchReaderData<InfiniteData<ArticlePage>>(
                client,
                queryKey,
                (data) => ({
                    ...data,
                    pages: data.pages.map((page) => ({
                        ...page,
                        articles: page.articles.map(clear),
                    })),
                }),
            );
        }
        if (pending) {
            void client.invalidateQueries(request);
        }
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
