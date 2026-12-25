import type { QueryClient } from "@tanstack/react-query";
import type {
    Article,
    ArticleQuery,
    BootstrapData,
} from "../../../shared/types.js";
import {
    type ArticleStateChange,
    patchReaderData,
    readerKeys,
    updateCachedArticleStates,
} from "../../api/query.js";
import {
    type ArticleCountChange,
    updateBootstrapCounts,
} from "./reader-state.js";

export type { ArticleStateChange };

type ArticleChanges = ReadonlyMap<number, ArticleStateChange>;

export function reconcileArticleStates(
    client: QueryClient,
    articles: Article[],
) {
    const delivered = new Map(articles.map((article) => [article.id, article]));
    updateCachedArticleStates(client, delivered);
    return delivered;
}

function applyChanges(client: QueryClient, changes: ArticleChanges) {
    const previous = new Map<number, Article>();
    updateCachedArticleStates(client, changes, previous);
    const counts: ArticleCountChange[] = [];
    const inverse = new Map<number, ArticleStateChange>();
    for (const [id, article] of previous) {
        const { isRead = article.isRead, isSaved = article.isSaved } =
            changes.get(id) ?? {};
        if (isRead === article.isRead && isSaved === article.isSaved) {
            continue;
        }
        counts.push({
            article,
            unreadDelta: Number(article.isRead) - Number(isRead),
            savedDelta: Number(isSaved) - Number(article.isSaved),
        });
        // Only undo fields that changed. A subsequent change to another field survives.
        inverse.set(id, {
            ...(isRead !== article.isRead && { isRead: article.isRead }),
            ...(isSaved !== article.isSaved && { isSaved: article.isSaved }),
        });
    }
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
                if (
                    feedId !== undefined &&
                    article.feedId !== feedId &&
                    !article.memberships?.some((link) => link.feedId === feedId)
                ) {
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
    return inverse;
}

export function updateReaderArticleStates(
    client: QueryClient,
    changes: ArticleChanges,
): () => void {
    const inverse = applyChanges(client, changes);
    return () => {
        applyChanges(client, inverse);
    };
}
