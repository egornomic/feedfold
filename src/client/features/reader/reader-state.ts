import { changedCustomPromptIds } from "../../../shared/ai-prompts.js";
import type { ReaderRoute } from "../../../shared/app-routes.js";
import { folderBranchIds } from "../../../shared/folder-tree.js";
import {
    type AppSettings,
    type Article,
    type ArticleFilters,
    type ArticlePage,
    type ArticleQuery,
    type ArticleState,
    articleMatchesState,
    type BootstrapData,
    groupsByFeed,
    type ReadingMode,
} from "../../../shared/types.js";

const FILTER_RULE_NAME_TEXT_LIMIT = 72;

export interface ArticleSettingsInvalidation {
    resetTranslationState: boolean;
    invalidatedSummaryPromptIds: ReadonlySet<string | null>;
}

export interface QueuePosition {
    article: Article;
    index: number;
}

export interface StoryGroup {
    articles: Article[];
    expanded: boolean;
}

// Keep every row in the cache. Navigation, scroll tracking and bulk actions
// must all see the same list, even if a lead disappears between pages.
export function visibleStories(
    rows: Article[],
    expanded: ReadonlySet<number>,
    activeId: number | null,
) {
    const stories = new Map<number, StoryGroup>();
    for (const article of rows) {
        const id = article.storyId;
        if (!id) {
            continue;
        }
        const story = stories.get(id);
        if (!story) {
            stories.set(id, {
                articles: [article],
                expanded: expanded.has(article.id),
            });
        } else {
            story.articles.push(article);
            if (article.id === activeId || expanded.has(article.id)) {
                story.expanded = true;
            }
        }
    }
    if (!stories.size) {
        return { articles: rows, stories, collapsed: undefined };
    }
    let collapsed: Article | undefined;
    const articles: Article[] = [];
    for (const row of rows) {
        const story = row.storyId && stories.get(row.storyId);
        if (!story) {
            articles.push(row);
        } else if (story.articles[0] === row) {
            if (story.expanded) {
                articles.push(...story.articles);
            } else {
                articles.push(row);
                collapsed ??= story.articles.find(
                    (item, index) => index > 0 && !item.isRead,
                );
            }
        }
    }
    return { articles, stories, collapsed };
}

// Refresh keeps the reading sequence. A new list or changed sort uses server
// order. Switching to a full feed from an open story extends the old sequence.
export function reconcileArticles(
    current: Article[],
    pages: ArticlePage[],
    query: ArticleQuery,
    mode: "refresh" | "replace" | "extend",
    position: QueuePosition | null,
    withState: (article: Article) => Article,
) {
    const grouped = groupsByFeed(query);
    const delivered = new Map<number, Article>();
    for (const page of pages) {
        for (const row of page.articles) {
            delivered.set(row.id, withState(row));
        }
    }

    const { state } = query;
    function latest(row: Article) {
        const fresh = delivered.get(row.id);
        return fresh && fresh.contentRevision >= row.contentRevision
            ? fresh
            : withState(row);
    }
    const articles: Article[] = [];
    if (!grouped && mode !== "replace") {
        // With an expired snapshot, we only know what disappeared up to
        // the last article in the refreshed window.
        const more = pages.at(-1)?.nextCursor;
        const removedIds = more ? pages[0]?.removedIds : undefined;
        const removed = removedIds && new Set(removedIds);
        const through =
            more && !removed
                ? current.findLastIndex(({ id }) => delivered.has(id))
                : current.length;
        for (const [index, row] of current.entries()) {
            const localEdit =
                state !== "hidden" && !articleMatchesState(row, state);
            const missing = removed ? removed.has(row.id) : index <= through;
            if (
                mode === "refresh" &&
                !delivered.has(row.id) &&
                missing &&
                !localEdit &&
                row.id !== position?.article.id
            ) {
                continue;
            }
            articles.push(latest(row));
            delivered.delete(row.id);
        }
    }

    // Only new rows remain. Grouped feeds replace whole pairs in server
    // order, including locally marked rows that still belong to the pair.
    const visible =
        grouped && mode === "refresh"
            ? new Set(current.map((row) => row.id))
            : null;
    for (const row of delivered.values()) {
        if (visible?.has(row.id) || articleMatchesState(row, state)) {
            articles.push(row);
        }
    }
    const incomplete = grouped && articles.length < delivered.size;
    if (position) {
        const { article, index } = position;
        const at = articles.findIndex((row) => row.id === article.id);
        const listed = articles[at];
        if (!listed) {
            articles.splice(index, 0, latest(article));
        } else if (article.contentRevision > listed.contentRevision) {
            articles[at] = withState(article);
        }
    }
    return { articles, incomplete };
}

type ArticlePageBatch = Pick<ArticlePage, "articles" | "nextCursor">;

export async function firstUnseenArticlePage(
    articles: Article[],
    cursor: string | null,
    loadPage: (cursor: string | null) => Promise<ArticlePageBatch | undefined>,
): Promise<ArticlePageBatch> {
    const seen = new Set(articles.map((article) => article.id));
    let next = cursor;
    for (;;) {
        const page = await loadPage(next);
        if (!page) {
            return { articles: [], nextCursor: next };
        }
        // A refresh can put already visible rows on a later page.
        const unseen = page.articles.filter(({ id }) => !seen.has(id));
        if (!cursor || unseen.length || !page.nextCursor) {
            return { articles: unseen, nextCursor: page.nextCursor };
        }
        next = page.nextCursor;
    }
}

export function readerRouteForSelection(
    state: ArticleState,
    feedId: number | null,
    folderId: number | null,
    search: string,
): ReaderRoute {
    if (feedId !== null) {
        return {
            kind: "reader",
            scope: "feed",
            scopeId: feedId,
            state,
            search,
        };
    }
    if (folderId !== null) {
        return {
            kind: "reader",
            scope: "folder",
            scopeId: folderId,
            state,
            search,
        };
    }
    return { kind: "reader", scope: "all", scopeId: null, state, search };
}

export function readerPageQuery(
    route: ReaderRoute,
    mode: ReadingMode,
    anchor: number | null = null,
): ArticleQuery {
    return {
        ...articleFiltersForReaderRoute(route),
        limit: 100,
        ...(mode === "grouped" ? { groupBy: "feed" } : {}),
        ...(anchor !== null ? { anchorId: anchor } : {}),
    };
}

export function articleFiltersForReaderRoute({
    state,
    scope,
    scopeId,
    search,
}: ReaderRoute): ArticleFilters {
    return {
        state,
        ...(scope === "feed" && scopeId !== null && { feedId: scopeId }),
        ...(scope === "folder" && scopeId !== null && { folderId: scopeId }),
        ...(search && { search }),
    };
}

export function shouldAutoMarkRoutedArticleRead(
    article: Article,
    openedArticleId: number | null,
): boolean {
    return !article.isRead && article.id !== openedArticleId;
}

export function filterRuleName(text: string): string {
    const label =
        text.length > FILTER_RULE_NAME_TEXT_LIMIT
            ? `${text.slice(0, FILTER_RULE_NAME_TEXT_LIMIT - 1).trimEnd()}…`
            : text;
    return `Filter: ${label}`;
}

export function readerScopeLabel(
    bootstrap: BootstrapData,
    feedId: number | null,
    folderId: number | null,
    state: ArticleState,
): string {
    if (state === "hidden") {
        return "Hidden articles";
    }
    if (feedId !== null) {
        return (
            bootstrap.feeds.find((feed) => feed.id === feedId)?.title ?? "Feed"
        );
    }
    if (folderId !== null) {
        return (
            bootstrap.folders.find((folder) => folder.id === folderId)?.name ??
            "Folder"
        );
    }
    if (state === "read") {
        return "Read";
    }
    if (state === "saved") {
        return "Saved";
    }
    return "Feed";
}

export function readerScopeUnreadCount(
    bootstrap: BootstrapData,
    feedId: number | null,
    folderId: number | null,
): number {
    if (feedId !== null) {
        return (
            bootstrap.feeds.find((feed) => feed.id === feedId)?.unreadCount ?? 0
        );
    }
    if (folderId !== null) {
        return (
            bootstrap.folders.find((folder) => folder.id === folderId)
                ?.unreadCount ?? 0
        );
    }
    return bootstrap.counts.unread;
}

export function refreshFeedIds(
    bootstrap: BootstrapData,
    feedId: number | null,
    folderId: number | null,
): number[] | undefined {
    if (feedId !== null) {
        return [feedId];
    }
    if (folderId === null) {
        return undefined;
    }
    const folderIds = folderBranchIds(folderId, bootstrap.folders);
    return bootstrap.feeds
        .filter(
            (feed) =>
                !feed.paused &&
                feed.folderId !== null &&
                folderIds.has(feed.folderId),
        )
        .map((feed) => feed.id);
}

export function articleSettingsInvalidation(
    previous: AppSettings,
    next: AppSettings,
): ArticleSettingsInvalidation {
    const invalidatedSummaryPromptIds = new Set<string | null>();
    if (previous.summaryPrompt !== next.summaryPrompt) {
        invalidatedSummaryPromptIds.add(null);
    }

    for (const id of changedCustomPromptIds(
        previous.customPrompts,
        next.customPrompts,
    )) {
        invalidatedSummaryPromptIds.add(id);
    }

    return {
        resetTranslationState:
            previous.translationLanguage !== next.translationLanguage ||
            previous.translationPrompt !== next.translationPrompt,
        invalidatedSummaryPromptIds,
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
