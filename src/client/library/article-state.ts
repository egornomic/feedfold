import type { QueryClient } from "@tanstack/react-query";
import type { ArticleQuery } from "../../shared/api/inputs.js";
import type { Article, BootstrapData } from "../../shared/types.js";
import {
    type ArticleStateChange,
    type ArticleUpdate,
    articleStates,
    patchReaderData,
    readerKeys,
} from "./queries.js";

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

export interface ArticleCountChange {
    article: Pick<Article, "feedId" | "memberships" | "hiddenByRuleIds">;
    unreadDelta: number;
    savedDelta: number;
}

function adjustUnread<T extends { id: number; unreadCount: number }>(
    items: Map<number, T>,
    id: number,
    delta: number,
) {
    const item = items.get(id);
    if (item) {
        items.set(item.id, {
            ...item,
            unreadCount: Math.max(0, item.unreadCount + delta),
        });
    }
    return item;
}

export function updateBootstrapCounts(
    bootstrap: BootstrapData,
    changes: ArticleCountChange[],
): BootstrapData {
    const counts = { ...bootstrap.counts };
    const feeds = new Map(bootstrap.feeds.map((feed) => [feed.id, feed]));
    const folders = new Map(
        bootstrap.folders.map((folder) => [folder.id, folder]),
    );
    for (const { article, unreadDelta, savedDelta } of changes) {
        counts.saved = Math.max(0, counts.saved + savedDelta);
        if (!unreadDelta || article.feedId === null) {
            continue;
        }
        const visible =
            article.memberships
                ?.filter(({ visible }) => visible)
                .map(({ feedId }) => feedId) ??
            (article.hiddenByRuleIds ? [] : [article.feedId]);
        if (!visible.length) {
            continue;
        }
        counts.unread = Math.max(0, counts.unread + unreadDelta);
        const updated = new Set<number>();
        for (const feedId of visible) {
            const feed = adjustUnread(feeds, feedId, unreadDelta);
            let folderId = feed?.folderId ?? null;
            while (folderId !== null && !updated.has(folderId)) {
                updated.add(folderId);
                const folder = adjustUnread(folders, folderId, unreadDelta);
                folderId = folder?.parentId ?? null;
            }
        }
    }
    return {
        ...bootstrap,
        counts,
        feeds: [...feeds.values()],
        folders: [...folders.values()],
    };
}
