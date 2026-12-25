import type { QueryClient } from "@tanstack/react-query";
import type {
    Article,
    ArticleQuery,
    BootstrapData,
} from "../../../shared/types.js";
import {
    type ArticleStateChange,
    articleLibrary,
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

function applyChanges(
    client: QueryClient,
    articles: readonly Article[],
    changes: ReadonlyMap<number, ArticleStateChange>,
) {
    const library = articleLibrary(client);
    const counts: ArticleCountChange[] = [];
    const inverse = new Map<number, ArticleStateChange>();
    for (const item of articles) {
        const article = library.current(item);
        const { id } = article;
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
    library.change(changes);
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
    return inverse;
}

export function updateReaderArticleStates(
    client: QueryClient,
    articles: readonly Article[],
    change: ArticleStateChange,
): () => void {
    const inverse = applyChanges(
        client,
        articles,
        new Map(articles.map(({ id }) => [id, change])),
    );
    return () => {
        applyChanges(client, articles, inverse);
    };
}
