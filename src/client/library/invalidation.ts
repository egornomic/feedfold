import type {
    InfiniteData,
    QueryClient,
    QueryFilters,
} from "@tanstack/react-query";
import type { ArticleQuery } from "../../shared/api/reading-inputs.js";
import {
    articleMatchesState,
    groupsByFeed,
} from "../../shared/reading/query.js";
import type { Article, ArticlePage } from "../../shared/types.js";
import type { ReaderDataInvalidation } from "../api/api-contract.js";
import { articleStates, patchReaderData, readerKeys } from "./cache.js";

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
