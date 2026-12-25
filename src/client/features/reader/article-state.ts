import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
    Article,
    ArticlePage,
    ArticleQuery,
    BootstrapData,
} from "../../../shared/types.js";
import {
    patchReaderData,
    readerKeys,
    updateCachedArticleStates,
} from "../../api/query.js";
import {
    type ArticleCountChange,
    updateBootstrapCounts,
} from "./reader-state.js";

export type ArticleStateChange = Partial<Pick<Article, "isRead" | "isSaved">>;
type ArticleChanges = ReadonlyMap<number, ArticleStateChange>;

export function reconcileArticleStates(
    client: QueryClient,
    articles: Article[],
) {
    updateCachedArticleStates(
        client,
        new Map(
            articles.map(({ id, isRead, isSaved }) => [
                id,
                { isRead, isSaved },
            ]),
        ),
    );
}

function cachedArticles(client: QueryClient, changes: ArticleChanges) {
    const articles = new Map<number, Article>();
    // The active queue takes precedence over details and older list pages.
    for (const article of client.getQueryData<Article[]>(readerKeys.queue) ??
        []) {
        if (changes.has(article.id)) {
            articles.set(article.id, article);
        }
    }
    const missing = new Set<number>();
    for (const id of changes.keys()) {
        if (articles.has(id)) {
            continue;
        }
        const detail = client.getQueryData<Article>(readerKeys.article(id));
        if (detail) {
            articles.set(id, detail);
        } else {
            missing.add(id);
        }
    }
    if (!missing.size) {
        return articles;
    }
    for (const [, data] of client.getQueriesData<InfiniteData<ArticlePage>>({
        queryKey: readerKeys.lists,
    })) {
        for (const page of data?.pages ?? []) {
            for (const article of page.articles) {
                if (missing.has(article.id)) {
                    articles.set(article.id, article);
                }
            }
        }
    }
    return articles;
}

function applyChanges(
    client: QueryClient,
    current: ReadonlyMap<number, Article>,
    changes: ArticleChanges,
) {
    const counts: ArticleCountChange[] = [];
    for (const [id, change] of changes) {
        const article = current.get(id);
        if (!article) {
            continue;
        }
        counts.push({
            article,
            unreadDelta:
                change.isRead === undefined
                    ? 0
                    : Number(article.isRead) - Number(change.isRead),
            savedDelta:
                change.isSaved === undefined
                    ? 0
                    : Number(change.isSaved) - Number(article.isSaved),
        });
    }
    updateCachedArticleStates(client, changes);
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
}

export function updateReaderArticleStates(
    client: QueryClient,
    changes: ArticleChanges,
): () => void {
    const previous = cachedArticles(client, changes);
    applyChanges(client, previous, changes);
    return () => {
        const latest = cachedArticles(client, changes);
        const rollback = new Map<number, ArticleStateChange>();
        for (const [id, change] of changes) {
            const before = previous.get(id);
            const article = latest.get(id);
            if (!article || !before) {
                continue;
            }
            rollback.set(id, {
                ...(change.isRead !== undefined &&
                article.isRead === change.isRead
                    ? { isRead: before.isRead }
                    : {}),
                ...(change.isSaved !== undefined &&
                article.isSaved === change.isSaved
                    ? { isSaved: before.isSaved }
                    : {}),
            });
        }
        applyChanges(client, latest, rollback);
    };
}
