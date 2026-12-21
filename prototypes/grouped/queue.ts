import { useMemo } from "react";
import { useArticleQueue as useReaderQueue } from "../../src/client/features/reader/article-queue";
import type { Article } from "../../src/shared/types";
import { useGrouped } from "./mode";

function latestByFeed(articles: Article[], singleFeed: boolean) {
    const time = (item: Article) =>
        Date.parse(item.publishedAt ?? item.discoveredAt);
    const latest = articles.toSorted((a, b) => time(b) - time(a));
    const groups = Map.groupBy(latest, (item) => item.feedId);
    return singleFeed
        ? articles
        : Array.from(groups.values()).flatMap((group) => group.slice(0, 2));
}

// Give the existing article reader and keyboard navigation the same order as the list.
export function useArticleQueue(options: Parameters<typeof useReaderQueue>[0]) {
    const queue = useReaderQueue(options);
    const grouped = useGrouped() && queue.readingMode === "magazine";
    const singleFeed = queue.loadedReaderRoute?.scope === "feed";
    const articles = useMemo(
        () =>
            grouped ? latestByFeed(queue.articles, singleFeed) : queue.articles,
        [grouped, queue.articles, singleFeed],
    );
    if (!grouped) {
        return queue;
    }
    return {
        ...queue,
        articles,
        activeArticleIndex: articles.findIndex(
            (item) => item.id === queue.activeArticleId,
        ),
        getArticles: () => latestByFeed(queue.getArticles(), singleFeed),
    };
}
