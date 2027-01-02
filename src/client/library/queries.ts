import {
    type InfiniteData,
    infiniteQueryOptions,
    queryOptions,
} from "@tanstack/react-query";
import type {
    ArticlePageRequest,
    ArticleQuery,
} from "../../shared/api/reading-inputs.js";
import type { Article, ArticlePage } from "../../shared/types.js";
import { api } from "../api/api.js";
import { articleStates, postMediaKey, readerKeys } from "./cache.js";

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
