import type { QueryClient } from "@tanstack/react-query";
import type { ArticleQuery } from "../../../shared/api/inputs.js";
import type { Article, BootstrapData } from "../../../shared/types.js";
import {
    type ArticleStateChange,
    type ArticleUpdate,
    articleStates,
    patchReaderData,
    readerKeys,
} from "../../api/query.js";
import {
    type ArticleCountChange,
    updateBootstrapCounts,
} from "./reader-state.js";

export function belongsToFeed(
    article: Pick<Article, "feedId" | "memberships">,
    feedId: number,
) {
    return (
        article.feedId === feedId ||
        article.memberships?.some((link) => link.feedId === feedId)
    );
}

function updateCounts(client: QueryClient, counts: ArticleCountChange[]) {
    // Keep the open queue stable. Reopening a cached list that gained
    // articles must start in server order, before pagination or grouping.
    client.removeQueries({
        queryKey: readerKeys.lists,
        predicate: (query) => {
            if (query.getObserversCount()) {
                return false;
            }
            const { state, feedId } = query.queryKey[2] as ArticleQuery;
            return counts.some(({ article, unreadDelta, savedDelta }) => {
                if (feedId !== undefined && !belongsToFeed(article, feedId)) {
                    return false;
                }
                return (
                    (state === "unread" && unreadDelta > 0) ||
                    (state === "read" && unreadDelta < 0) ||
                    (state === "saved" && savedDelta > 0)
                );
            });
        },
    });
    patchReaderData<BootstrapData>(client, readerKeys.bootstrap, (bootstrap) =>
        updateBootstrapCounts(bootstrap, counts),
    );
}

export function updateReaderArticleStates(
    client: QueryClient,
    articles: readonly Article[],
    change: ArticleStateChange,
): () => void {
    const flags = articleStates(client);
    function apply(updates: ArticleUpdate[]) {
        const previous = articles.map(flags.current);
        flags.change(updates);
        const undo: ArticleUpdate[] = [];
        const counts: ArticleCountChange[] = [];
        for (const article of previous) {
            const next = flags.current(article);
            if (next === article) {
                continue;
            }
            const unreadDelta = Number(article.isRead) - Number(next.isRead);
            const savedDelta = Number(next.isSaved) - Number(article.isSaved);
            counts.push({ article, unreadDelta, savedDelta });
            // Only reverse changed fields. A save must survive a failed read.
            undo.push({
                id: article.id,
                ...(unreadDelta && { isRead: article.isRead }),
                ...(savedDelta && { isSaved: article.isSaved }),
            });
        }
        updateCounts(client, counts);
        return undo;
    }
    const undo = apply(articles.map(({ id }) => ({ id, ...change })));
    return () => {
        apply(undo);
    };
}
