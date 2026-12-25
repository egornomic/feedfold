import {
    skipToken,
    useInfiniteQuery,
    useIsMutating,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { appRoutePath, type ReaderRoute } from "../../../shared/app-routes";
import {
    type Article,
    articleMatchesState,
    groupsByFeed,
    type ReadingMode,
} from "../../../shared/types";
import { errorMessage } from "../../api/api";
import {
    articleLibrary,
    articlePagesQuery,
    articleQuery,
    expiredArticlePage,
    readerKeys,
} from "../../api/query";
import type { AppRouteController } from "../../app/route";
import { useDelayedPending } from "../../ui/loading";
import {
    articlesWithContextReturn,
    type ContextArticleReturn,
} from "./contextual-filter";
import { counterMutationsForFeed } from "./reader-data";
import {
    appendUnseenArticles,
    firstUnseenArticlePage,
    readerPageQuery,
    retainReadingPosition,
} from "./reader-state";

// A detail request has no feed filter. Keep the menu and rule explanation
// for the subscription the reader opened while that link still exists.
function detailInQueue(detail: Article, listed: Article): Article {
    return detail.feedId !== listed.feedId &&
        detail.memberships?.some(({ feedId }) => feedId === listed.feedId)
        ? withSubscription(detail, listed)
        : detail;
}

function withSubscription(article: Article, listed: Article): Article {
    const { feedId, feedTitle, folderId, memberships, hiddenByRuleIds } =
        listed;
    if (
        feedId === article.feedId &&
        feedTitle === article.feedTitle &&
        folderId === article.folderId &&
        memberships === article.memberships &&
        hiddenByRuleIds === article.hiddenByRuleIds
    ) {
        return article;
    }
    return {
        ...article,
        feedId,
        feedTitle,
        folderId,
        memberships,
        hiddenByRuleIds,
    };
}

export type ArticleQueueController = ReturnType<typeof useArticleQueue>;

// An article opened by link loads before its list; the list then loads around that article
// until the reader returns to it.
type ListAnchor =
    | { phase: "awaiting-article"; articleId: number }
    | { phase: "around-article"; articleId: number }
    | { phase: "unanchored" };

interface ArticleQueueOptions {
    route: AppRouteController;
    mutationRevision: number;
    enabled: boolean;
    readingMode: ReadingMode;
    onReadingModeChange: (mode: ReadingMode) => void;
    showToast: (message: string) => void;
}

export function useArticleQueue({
    route,
    mutationRevision,
    enabled,
    readingMode,
    onReadingModeChange,
    showToast,
}: ArticleQueueOptions) {
    const client = useQueryClient();
    const [reloadRevision, setReloadRevision] = useState(0);
    const reconciliationRevision = mutationRevision + reloadRevision;
    const { data: articles = [] } = useQuery<Article[]>({
        queryKey: readerKeys.queue,
        initialData: [] as Article[],
        queryFn: skipToken,
        // The queue already reuses unchanged rows and prepared bodies.
        structuralSharing: false,
    });
    const library = articleLibrary(client);
    const getArticles = useCallback(
        () => client.getQueryData<Article[]>(readerKeys.queue) ?? [],
        [client],
    );
    const setArticles = useCallback(
        (rows: Article[]) => {
            client.setQueryData(readerKeys.queue, rows);
        },
        [client],
    );
    const [displayedReadingMode, setDisplayedReadingMode] =
        useState(readingMode);
    const [loadedReaderRoute, setLoadedReaderRoute] =
        useState<ReaderRoute | null>(null);
    const [activeArticleId, setActiveArticleId] = useState<number | null>(
        route.routedArticleId,
    );
    const [expandedKeyboardTargetId, setExpandedKeyboardTargetId] = useState<
        number | null
    >(route.routedArticleId);
    const [queryRevision, setQueryRevision] = useState(0);
    const fullContentLoadedIds = useRef(new Set<number>());
    const openingArticleIds = useRef(new Set<number>());
    const contextReturn = useRef<
        (ContextArticleReturn & { route: ReaderRoute }) | null
    >(null);
    const [listAnchor, setListAnchor] = useState<ListAnchor>(() =>
        route.routedArticleId === null
            ? { phase: "unanchored" }
            : { phase: "awaiting-article", articleId: route.routedArticleId },
    );
    const anchor =
        listAnchor.phase === "unanchored" ? null : listAnchor.articleId;
    const applied = useRef<{
        key: string;
        data: unknown;
        updatedAt: number;
        reconciliationRevision: number;
    } | null>(null);
    const appliedDetail = useRef<Article | null>(null);
    const previousRouteKind = useRef(route.route.kind);

    const request = readerPageQuery(route.readerRoute, readingMode, anchor);
    const grouped = groupsByFeed(request);
    const changingCounters =
        useIsMutating(
            counterMutationsForFeed(
                route.routedArticleId === null ? request.feedId : null,
            ),
        ) > 0;
    const detail = useQuery({
        ...articleQuery(route.routedArticleId ?? 0),
        enabled: enabled && route.routedArticleId !== null && !changingCounters,
    });
    const options = articlePagesQuery(request);
    const requestKey = JSON.stringify(options.queryKey);
    const pages = useInfiniteQuery({
        ...options,
        enabled:
            enabled &&
            listAnchor.phase !== "awaiting-article" &&
            route.view === "reader" &&
            !changingCounters,
    });
    const refetchPages = pages.refetch;
    const latestRequestKey = useRef(requestKey);
    latestRequestKey.current = requestKey;

    // The list and the body are fetched separately. A publisher can correct
    // the story between those requests, in either response order.
    const mergeArticle = useCallback(
        (detail: Article, opening = false) => {
            const rows = getArticles();
            const index = rows.findIndex(({ id }) => id === detail.id);
            const listed = rows[index];
            if (listed && listed.contentRevision > detail.contentRevision) {
                void client.invalidateQueries(
                    { queryKey: readerKeys.article(detail.id) },
                    { cancelRefetch: false },
                );
                return false;
            }
            const article = library.current(detail);
            fullContentLoadedIds.current.add(article.id);
            if (listed) {
                setArticles(rows.with(index, detailInQueue(article, listed)));
            } else if (opening) {
                setArticles([article, ...rows]);
            }
            return true;
        },
        [client, getArticles, library, setArticles],
    );

    useLayoutEffect(() => {
        const article = detail.data;
        if (
            !article ||
            article.id !== route.routedArticleId ||
            changingCounters ||
            (appliedDetail.current === article &&
                fullContentLoadedIds.current.has(article.id)) ||
            !mergeArticle(article, true)
        ) {
            return;
        }
        appliedDetail.current = article;
        if (listAnchor.phase !== "awaiting-article") {
            return;
        }
        const context = route.articleContext();
        const surrounding: ReaderRoute = context?.route ?? {
            kind: "reader",
            scope: article.feedId === null ? "all" : "feed",
            scopeId: article.feedId,
            state:
                article.feedId === null
                    ? "saved"
                    : article.hiddenByRuleIds
                      ? "hidden"
                      : "all",
            search: "",
        };
        route.setArticleContext(surrounding, context?.articleIndex);
        setLoadedReaderRoute(surrounding);
        setListAnchor({
            phase: "around-article",
            articleId: listAnchor.articleId,
        });
    }, [
        mergeArticle,
        detail.data,
        route.routedArticleId,
        listAnchor,
        changingCounters,
        route.articleContext,
        route.setArticleContext,
    ]);

    useLayoutEffect(() => {
        if (route.routedArticleId !== null) {
            setActiveArticleId(route.routedArticleId);
        }
        const returning =
            previousRouteKind.current === "article" &&
            route.route.kind === "reader";
        previousRouteKind.current = route.route.kind;
        if (!returning) {
            return;
        }
        setListAnchor({ phase: "unanchored" });
        setActiveArticleId(null);
        setExpandedKeyboardTargetId(null);
        if (grouped) {
            // The open article may have been outside its feed's latest pair.
            applied.current = null;
        } else if (applied.current) {
            // Back filters immediately. Recheck the same pages after any
            // pending edits settle, including edits that failed.
            applied.current.data = undefined;
        }
        const target = contextReturn.current;
        setArticles(
            getArticles().filter(
                (article) =>
                    article.id === target?.article.id ||
                    articleMatchesState(article, route.readerRoute.state),
            ),
        );
    }, [
        route.route.kind,
        route.routedArticleId,
        route.readerRoute.state,
        grouped,
        getArticles,
        setArticles,
    ]);

    useLayoutEffect(() => {
        if (!pages.data || route.view !== "reader" || changingCounters) {
            return;
        }
        if (
            applied.current?.key === requestKey &&
            applied.current.data === pages.data &&
            applied.current.updatedAt === pages.dataUpdatedAt &&
            applied.current.reconciliationRevision === reconciliationRevision
        ) {
            return;
        }
        const sameQueue = applied.current?.key === requestKey;
        const reconcile =
            sameQueue &&
            applied.current?.reconciliationRevision !== reconciliationRevision;
        // A server event can replace the refetch awaited by an explicit change.
        // Keep that change pending until the replacement delivers fresh articles.
        if (reconcile && (pages.isFetching || pages.isStale)) {
            return;
        }
        const target = contextReturn.current;
        const returnTarget =
            target &&
            appRoutePath(target.route) === appRoutePath(route.readerRoute)
                ? target
                : null;
        const current = getArticles();
        const live = sameQueue && !reconcile;
        // A grouped delivery replaces whole pairs in feed order. Keep locally
        // marked rows in place while they still belong to the delivered pair.
        const visibleIds = grouped && live ? new Set<number>() : null;
        const prepared = new Map<number, Article>();
        for (const article of current) {
            visibleIds?.add(article.id);
            if (fullContentLoadedIds.current.has(article.id)) {
                prepared.set(article.id, article);
            }
        }
        // A snapshot contains each article once. Use live flags for the
        // filter, including for a list opened from the cache.
        const { state } = route.readerRoute;
        const delivered = new Map<number, Article>();
        let next: Article[] = [];
        for (const page of pages.data.pages) {
            for (const row of page.articles) {
                const article = library.current(row);
                delivered.set(article.id, article);
                if (
                    visibleIds?.has(article.id) ||
                    articleMatchesState(article, state)
                ) {
                    next.push(prepared.get(article.id) ?? article);
                }
            }
        }
        // The next matching headline is outside the cached pair after a read.
        if (
            grouped &&
            !sameQueue &&
            anchor === null &&
            next.length < delivered.size
        ) {
            void refetchPages({ cancelRefetch: false });
        }
        // A grouped delivery or an explicit change takes the server order.
        // Otherwise new stories join the end of the current reading sequence.
        const keepOrder =
            !grouped &&
            !reconcile &&
            (sameQueue || (route.routedArticleId !== null && anchor === null));
        if (keepOrder) {
            const retained = live
                ? retainReadingPosition(
                      current,
                      delivered,
                      pages.hasNextPage,
                      pages.data.pages[0]?.removedIds,
                      state,
                      state === "hidden"
                          ? route.routedArticleId
                          : activeArticleId,
                  )
                : current;
            next = appendUnseenArticles(retained, next);
        }
        next = articlesWithContextReturn(next, returnTarget);
        if (detail.data && route.routedArticleId === detail.data.id) {
            next = articlesWithContextReturn(next, {
                article: detail.data,
                index: current.findIndex(
                    (article) => article.id === detail.data.id,
                ),
            });
        }
        // A corrected story keeps its place. Only reuse a body if it is
        // still current, including when returning from another route.
        const ready = new Set<number>();
        next = next.map((row) => {
            const fresh = delivered.get(row.id);
            const article =
                fresh && fresh.contentRevision > row.contentRevision
                    ? fresh
                    : library.current(row);
            if (
                readingMode === "expanded" ||
                prepared.get(article.id)?.contentRevision ===
                    article.contentRevision ||
                (article.id === detail.data?.id &&
                    detail.data.contentRevision === article.contentRevision)
            ) {
                ready.add(article.id);
            }
            return fresh ? withSubscription(article, fresh) : article;
        });
        fullContentLoadedIds.current = ready;
        applied.current = {
            key: requestKey,
            data: pages.data,
            updatedAt: pages.dataUpdatedAt,
            reconciliationRevision,
        };
        setArticles(next);
        setLoadedReaderRoute(route.readerRoute);
        setDisplayedReadingMode(readingMode);
        // A refresh can finish while the route still points to the previous article.
        // Only navigation selects an article in the open reader.
        if (route.routedArticleId === null) {
            setActiveArticleId((id) =>
                sameQueue && next.some((article) => article.id === id)
                    ? id
                    : null,
            );
        }
        if (!sameQueue) {
            setQueryRevision((revision) => revision + 1);
            setExpandedKeyboardTargetId(
                returnTarget && readingMode === "expanded"
                    ? returnTarget.article.id
                    : null,
            );
        }
        if (returnTarget) {
            contextReturn.current = null;
        }
    }, [
        pages.data,
        pages.dataUpdatedAt,
        pages.hasNextPage,
        pages.isFetching,
        pages.isStale,
        refetchPages,
        library,
        reconciliationRevision,
        activeArticleId,
        anchor,
        grouped,
        requestKey,
        readingMode,
        route.view,
        route.routedArticleId,
        route.readerRoute,
        detail.data,
        changingCounters,
        setArticles,
        getArticles,
    ]);

    useLayoutEffect(() => {
        if (
            pages.isError &&
            readingMode !== displayedReadingMode &&
            loadedReaderRoute
        ) {
            onReadingModeChange(displayedReadingMode);
            showToast(
                `Could not change reading view: ${errorMessage(pages.error)}`,
            );
        }
    }, [
        pages.isError,
        pages.error,
        readingMode,
        displayedReadingMode,
        loadedReaderRoute,
        onReadingModeChange,
        showToast,
    ]);

    const nextCursor = pages.data?.pages.at(-1)?.nextCursor ?? null;
    const loadMoreArticles = useCallback(async (): Promise<Article[]> => {
        // Scrolling and Next can request the same page. Share that download.
        const options = { cancelRefetch: false, throwOnError: true };
        const download = async (cursor: string | null) => {
            if (latestRequestKey.current !== requestKey) {
                return;
            }
            const page = cursor
                ? await pages.fetchNextPage({ cancelRefetch: false })
                : null;
            if (latestRequestKey.current !== requestKey) {
                return;
            }
            // Reopen the loaded window if the server reclaimed its snapshot.
            const result =
                !page || expiredArticlePage(page.error)
                    ? await pages.refetch(options)
                    : page;
            if (result.isError) {
                throw result.error;
            }
            if (latestRequestKey.current !== requestKey || !result.data) {
                return;
            }
            // Next may join a refresh already started by a server event.
            const refresh = !cursor || result.data.pageParams.at(-1) !== cursor;
            const last = result.data.pages.at(-1);
            const candidates = refresh
                ? result.data.pages.flatMap((page) => page.articles)
                : (last?.articles ?? []);
            return {
                articles: candidates
                    .map(library.current)
                    .filter((article) =>
                        articleMatchesState(article, route.readerRoute.state),
                    ),
                nextCursor: last?.nextCursor ?? null,
            };
        };
        try {
            // At the end, check for new deliveries even if an event was missed.
            const { articles: appended } = await firstUnseenArticlePage(
                getArticles(),
                nextCursor,
                download,
            );
            if (latestRequestKey.current !== requestKey) {
                return [];
            }
            setArticles(appendUnseenArticles(getArticles(), appended));
            return appended;
        } catch (error) {
            showToast(`Could not load more articles: ${errorMessage(error)}`);
            return [];
        }
    }, [
        getArticles,
        nextCursor,
        library,
        pages,
        requestKey,
        route.readerRoute.state,
        setArticles,
        showToast,
    ]);

    const loadArticles = useCallback(async () => {
        await client.invalidateQueries({ queryKey: readerKeys.lists });
        setReloadRevision((revision) => revision + 1);
    }, [client]);
    const selectArticle = useCallback((id: number, keyboardTarget = false) => {
        setActiveArticleId(id);
        setExpandedKeyboardTargetId(keyboardTarget ? id : null);
    }, []);
    const activeArticleIndex = useMemo(
        () => articles.findIndex((article) => article.id === activeArticleId),
        [articles, activeArticleId],
    );
    const articleReady =
        route.routedArticleId !== null &&
        articles.some((article) => article.id === route.routedArticleId);
    const loading =
        route.routedArticleId !== null
            ? !articleReady && detail.isPending
            : pages.isPending;
    const showLoading = useDelayedPending(
        loading && route.route.kind === "reader",
        requestKey,
    );
    const error =
        route.routedArticleId !== null
            ? !articleReady && detail.error
                ? errorMessage(detail.error)
                : null
            : pages.error && !pages.data
              ? errorMessage(pages.error)
              : null;

    return {
        loadMoreError: pages.isFetchNextPageError,
        queueReady:
            pages.data !== undefined && applied.current?.key === requestKey,
        readingMode: displayedReadingMode,
        articles,
        getArticles,
        loading,
        showLoading: loading && (route.route.kind !== "reader" || showLoading),
        loadedReaderRoute,
        loadingMore:
            pages.isFetchingNextPage || (articleReady && pages.isPending),
        error,
        nextCursor,
        activeArticleId,
        activeArticle: articles[activeArticleIndex] ?? null,
        activeArticleIndex,
        expandedKeyboardTargetId,
        queryRevision,
        fullContentLoadedIds,
        openingArticleIds,
        loadArticles,
        loadMoreArticles,
        selectArticle,
        clearKeyboardTarget: () => setExpandedKeyboardTargetId(null),
        mergeArticle,
        preserveContextArticle: (
            article: Article,
            index: number,
            returnRoute: ReaderRoute,
        ) => {
            contextReturn.current = { article, index, route: returnRoute };
        },
        invalidate: () => {
            void client.invalidateQueries({ queryKey: readerKeys.lists });
        },
        retryRoutedArticle: () => {
            void detail.refetch();
        },
    };
}
