import {
    type InfiniteData,
    infiniteQueryOptions,
    type QueryClient,
    type QueryFilters,
    queryOptions,
} from "@tanstack/react-query";
import type {
    ArticlePageRequest,
    ArticleQuery,
} from "../../shared/api/inputs.js";
import {
    articleMatchesState,
    groupsByFeed,
} from "../../shared/reading/query.js";
import type { Article, ArticlePage } from "../../shared/types.js";
import { api } from "../api/api.js";
import type { ReaderDataInvalidation } from "../api/api-client.js";
import {
    articleStates,
    patchReaderData,
    postMediaKey,
    readerKeys,
} from "./cache.js";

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
        queryKey: [...postMediaKey, articleId, "x", postId],
        queryFn: ({ signal }) => api.xArticleMedia(articleId, postId, signal),
    });
export const telegramArticleMediaQuery = (articleId: number) =>
    queryOptions({
        queryKey: [...postMediaKey, articleId, "telegram"],
        queryFn: ({ signal }) => api.telegramArticleMedia(articleId, signal),
    });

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
