import {
    hashKey,
    type InfiniteData,
    QueryClient,
    type QueryKey,
    replaceEqualDeep,
    skipToken,
} from "@tanstack/react-query";
import { ApiError } from "../../shared/api/error.js";
import type { Article, ArticlePage } from "../../shared/types.js";
import {
    type ArticleStateChange,
    type ArticleUpdate,
    pendingArticleEdits,
} from "./article-edits.js";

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
                    !(
                        error instanceof TypeError && navigator.onLine === false
                    ) &&
                    !expiredArticlePage(error) &&
                    !(error instanceof ApiError && error.status < 500),
                // IPC remains available when the computer has no network connection.
                networkMode: "always",
            },
            mutations: { retry: false, networkMode: "always" },
        },
    });
    // The server checks every publisher in one attempt. Reuse a failed
    // preload when opening the post. The reader can retry from the article.
    client.setQueryDefaults(postMediaKey, {
        retry: false,
        retryOnMount: false,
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

export const rulePreviewKey = ["rule-preview"] as const;
export const postMediaKey = ["article-media"] as const;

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
