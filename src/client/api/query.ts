import {
    hashKey,
    type InfiniteData,
    infiniteQueryOptions,
    QueryClient,
    type QueryFilters,
    type QueryKey,
    queryOptions,
    replaceEqualDeep,
    skipToken,
} from "@tanstack/react-query";
import {
    type Article,
    type ArticlePage,
    type ArticlePageRequest,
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
    // A background download can finish after extraction has already
    // supplied a newer body. Compare revisions at the point of cache write.
    client.setQueryDefaults(readerKeys.details, {
        structuralSharing: (previous, next) => {
            const cached = previous as Article | undefined;
            const incoming = next as Article;
            return cached && cached.contentRevision > incoming.contentRevision
                ? cached
                : replaceEqualDeep(cached, incoming);
        },
    });
    // The flag store lives until sign-out. Individual articles expire with their views.
    client.setQueryDefaults(readerKeys.states, {
        queryFn: skipToken,
        gcTime: Infinity,
    });
    // Several overlapping lists can expire together. Discard unused flags once,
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
                client.getQueryData<ArticleStates>(readerKeys.states)?.prune();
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

// Each response contains all settings. Keep writes in order across tabs in Settings.
export const settingsMutation = {
    scope: { id: "settings" },
    mutationFn: api.updateSettings,
};
export const settingsMutationKey = (userId: string) => ["settings", userId];

export const authConfigQuery = queryOptions({
    queryKey: ["auth-config"],
    queryFn: () => api.authConfig(),
});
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
            articleStates(client).receive(signal, reader.article(id, signal)),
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

export type ArticleUpdate = { id: number } & ArticleStateChange;
interface Flag {
    value: boolean;
    version: number;
}
type ArticleStatus = Partial<Record<keyof ArticleStateChange, Flag>>;

// Cached pages and prepared bodies share the same read and saved flags.
// Order responses by request start. Saving must not block an independent read.
class ArticleStates {
    private readonly states = new Map<number, ArticleStatus>();
    private version = 0;

    constructor(private readonly client: QueryClient) {}

    current = (article: Article): Article => {
        const state = this.states.get(article.id);
        const isRead = state?.isRead?.value ?? article.isRead;
        const isSaved = state?.isSaved?.value ?? article.isSaved;
        return isRead === article.isRead && isSaved === article.isSaved
            ? article
            : { ...article, isRead, isSaved };
    };

    private merge(
        updates: readonly ArticleUpdate[],
        version: number,
        pending?: ReadonlyMap<number, ArticleStateChange>,
    ) {
        for (const update of updates) {
            const { id } = update;
            const state = this.states.get(id) ?? {};
            const editing = pending?.get(id);
            for (const field of ["isRead", "isSaved"] as const) {
                const value = update[field];
                if (
                    value !== undefined &&
                    editing?.[field] === undefined &&
                    version >= (state[field]?.version ?? 0)
                ) {
                    state[field] = { value, version };
                }
            }
            this.states.set(id, state);
        }
    }

    change(updates: readonly ArticleUpdate[]) {
        this.merge(updates, ++this.version);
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
        if (!signal.aborted) {
            this.merge(
                "articles" in result ? result.articles : [result],
                version,
                pending,
            );
        }
        return result;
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
}

export function articleStates(client: QueryClient) {
    let flags = client.getQueryData<ArticleStates>(readerKeys.states);
    if (!flags) {
        flags = new ArticleStates(client);
        client.setQueryData(readerKeys.states, flags);
    }
    return flags;
}

async function loadArticlePage(
    reader: Pick<typeof api, "articles">,
    request: ArticlePageRequest,
    signal: AbortSignal,
): Promise<ArticlePage> {
    const { storyStartCursor, continuesStory, ...page } = await reader.articles(
        request,
        signal,
    );
    if (!storyStartCursor && !continuesStory) {
        return page;
    }

    // A reload can land in the middle of a thread. Give the reader the
    // complete story before exposing counts or a bulk read action.
    const articles: Article[] = [];
    let cursor = storyStartCursor;
    while (cursor) {
        const earlier = await reader.articles({ cursor }, signal);
        articles.push(...earlier.articles);
        cursor = earlier.nextCursor ?? undefined;
    }
    const anchorIndex =
        page.anchorIndex === null ? null : page.anchorIndex + articles.length;
    articles.push(...page.articles);
    // Stop at the end of the split story. Fetching whole pages here can
    // pull the entire backlog into "Mark loaded articles as read".
    let { nextCursor } = page;
    let more = continuesStory;
    while (more && nextCursor) {
        const part = await reader.articles(
            { cursor: nextCursor, through: "story" },
            signal,
        );
        articles.push(...part.articles);
        nextCursor = part.nextCursor;
        more = part.continuesStory;
    }
    return { ...page, articles, anchorIndex, nextCursor };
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
            return articleStates(client).receive(
                signal,
                loadArticlePage(reader, request, signal),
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
    const flags = articleStates(client);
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
                    !articleMatchesState(flags.current(article), state),
            ),
        )
    ) {
        return;
    }
    flags.change([{ id: reason.id, ...reason.state }]);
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
    // A download that started before the settings change can include a
    // summary that the server discarded. Restart only those in progress.
    for (const { queryKey, state } of client
        .getQueryCache()
        .findAll({ queryKey: readerKeys.details })) {
        const pending = state.fetchStatus === "fetching";
        const request = { queryKey, exact: true };
        if (pending) {
            void client.cancelQueries(request);
        }
        patchReaderData(client, queryKey, clear);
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

export async function connectYouTube(userId: string, filterShorts: boolean) {
    const { url } = await httpRequest<{ url: string }>("/api/youtube/connect", {
        method: "POST",
        headers: { "X-Feedfold-Account": userId },
        body: JSON.stringify({ filterShorts }),
    });
    window.location.assign(url);
}
