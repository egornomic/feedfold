import type { ReaderRoute } from "../../../shared/app-routes.js";
import { folderBranchIds } from "../../../shared/folder-tree.js";
import type {
    AppSettings,
    Article,
    ArticleQuery,
    ArticleState,
    BootstrapData,
    ReadingMode,
} from "../../../shared/types.js";

const FILTER_RULE_NAME_TEXT_LIMIT = 72;

export interface ArticleSettingsInvalidation {
    resetTranslationState: boolean;
    invalidatedSummaryPromptIds: ReadonlySet<string | null>;
}

export interface AppendedArticles {
    articles: Article[];
    appended: Article[];
}

export interface ArticlePageBatch {
    candidates: Article[];
    nextCursor: string | null;
}

export function articleMatchesState(
    article: Article,
    state: ArticleState,
): boolean {
    if (state === "hidden") {
        return Boolean(article.hiddenByRuleIds);
    }
    if (state === "unread") {
        return !article.isRead;
    }
    if (state === "read") {
        return article.isRead;
    }
    if (state === "saved") {
        return article.isSaved;
    }
    return true;
}

export function appendUnseenArticles(
    articles: Article[],
    candidates: Article[],
): AppendedArticles {
    const ids = new Set(articles.map((article) => article.id));
    const appended = candidates.filter((article) => {
        if (ids.has(article.id)) {
            return false;
        }
        ids.add(article.id);
        return true;
    });
    return {
        articles: appended.length === 0 ? articles : [...articles, ...appended],
        appended,
    };
}

export async function firstUnseenArticlePage(
    articles: Article[],
    cursor: string,
    loadPage: (cursor: string) => Promise<ArticlePageBatch | undefined>,
): Promise<ArticlePageBatch & { appended: Article[] }> {
    let nextCursor: string | null = cursor;
    while (nextCursor) {
        const page = await loadPage(nextCursor);
        if (!page) {
            return { candidates: [], nextCursor, appended: [] };
        }
        const appended = appendUnseenArticles(
            articles,
            page.candidates,
        ).appended;
        if (appended.length > 0 || page.nextCursor === null) {
            return { ...page, appended };
        }
        nextCursor = page.nextCursor;
    }
    return { candidates: [], nextCursor: null, appended: [] };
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
) {
    return articleQueryForReaderRoute(route, {
        limit: mode === "expanded" ? 20 : 100,
        includeContent: mode === "expanded",
        ...(mode === "grouped" ? { groupBy: "feed" } : {}),
        ...(anchor !== null ? { anchorId: anchor } : {}),
    });
}

export function articleQueryForReaderRoute(
    route: ReaderRoute,
    options: Pick<
        ArticleQuery,
        "limit" | "includeContent" | "cursor" | "anchorId" | "groupBy"
    > = {},
): ArticleQuery {
    return {
        state: route.state,
        ...(route.scope === "feed" && route.scopeId !== null
            ? { feedId: route.scopeId }
            : {}),
        ...(route.scope === "folder" && route.scopeId !== null
            ? { folderId: route.scopeId }
            : {}),
        ...(route.search ? { search: route.search } : {}),
        ...options,
    };
}

export function shouldAutoMarkRoutedArticleRead(
    article: Article,
    routedArticleId: number | null,
    manuallyUnreadArticleIds: ReadonlySet<number>,
): boolean {
    return (
        article.id === routedArticleId &&
        !article.isRead &&
        !manuallyUnreadArticleIds.has(article.id)
    );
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
            (feed) => feed.folderId !== null && folderIds.has(feed.folderId),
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

    const nextCustomPrompts = new Map(
        next.customPrompts.map((prompt) => [prompt.id, prompt.prompt]),
    );
    for (const prompt of previous.customPrompts) {
        if (nextCustomPrompts.get(prompt.id) !== prompt.prompt) {
            invalidatedSummaryPromptIds.add(prompt.id);
        }
    }

    return {
        resetTranslationState:
            previous.translationLanguage !== next.translationLanguage ||
            previous.translationPrompt !== next.translationPrompt,
        invalidatedSummaryPromptIds,
    };
}

export function invalidateArticleSummaries(
    articles: Article[],
    promptIds: ReadonlySet<string | null>,
): Article[] {
    if (promptIds.size === 0) {
        return articles;
    }
    return articles.map((article) =>
        article.aiSummary && promptIds.has(article.aiSummary.promptId)
            ? { ...article, aiSummary: null }
            : article,
    );
}

export interface ArticleCountChange {
    article: Pick<
        Article,
        "feedId" | "folderId" | "memberships" | "hiddenByRuleIds"
    >;
    unreadDelta: number;
    savedDelta: number;
}

function adjustUnread<T extends { id: number; unreadCount: number }>(
    items: Map<number, T>,
    id: number | null,
    delta: number,
) {
    const item = id === null ? undefined : items.get(id);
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
