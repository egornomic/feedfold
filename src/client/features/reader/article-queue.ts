import {
    skipToken,
    useInfiniteQuery,
    useIsMutating,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import {
    type Dispatch,
    type SetStateAction,
    useCallback,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { appRoutePath, type ReaderRoute } from "../../../shared/app-routes";
import type { Article, ReadingMode } from "../../../shared/types";
import { errorMessage } from "../../api/api";
import { articlePagesQuery, articleQuery, readerKeys } from "../../api/query";
import type { AppRouteController } from "../../app/route";
import { useDelayedPending } from "../../ui/loading";
import { reconcileArticleStates } from "./article-state";
import {
    articlesWithContextReturn,
    type ContextArticleReturn,
} from "./contextual-filter";
import { counterMutationsForFeed } from "./reader-data";
import {
    appendUnseenArticles,
    articleMatchesState,
    firstUnseenArticlePage,
    readerPageQuery,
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

export interface ArticleQueueController {
    loadMoreError: boolean;
    queueReady: boolean;
    readingMode: ReadingMode;
    articles: Article[];
    setArticles: Dispatch<SetStateAction<Article[]>>;
    getArticles: () => Article[];
    loading: boolean;
    showLoading: boolean;
    loadedReaderRoute: ReaderRoute | null;
    loadingMore: boolean;
    error: string | null;
    nextCursor: string | null;
    activeArticleId: number | null;
    activeArticle: Article | null;
    activeArticleIndex: number;
    expandedKeyboardTargetId: number | null;
    queryRevision: number;
    fullContentLoadedIds: React.RefObject<Set<number>>;
    openingArticleIds: React.RefObject<Set<number>>;
    loadArticles: () => Promise<void>;
    refreshQueue: () => Promise<void>;
    loadOlderArticles: () => Promise<Article[]>;
    selectArticle: (articleId: number, keyboardTarget?: boolean) => void;
    clearKeyboardTarget: () => void;
    mergeArticle: (article: Article) => void;
    preserveContextArticle: (
        article: Article,
        articleIndex: number,
        returnRoute: ReaderRoute,
    ) => void;
    invalidate: () => void;
    retryRoutedArticle: () => void;
}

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
}: ArticleQueueOptions): ArticleQueueController {
    const client = useQueryClient();
    const [reloadRevision, setReloadRevision] = useState(0);
    const reconciliationRevision = mutationRevision + reloadRevision;
    const { data: articles = [] } = useQuery<Article[]>({
        queryKey: readerKeys.queue,
        initialData: [] as Article[],
        queryFn: skipToken,
    });
    const getArticles = useCallback(
        () => client.getQueryData<Article[]>(readerKeys.queue) ?? [],
        [client],
    );
    const setArticles: Dispatch<SetStateAction<Article[]>> = useCallback(
        (update) => {
            client.setQueryData<Article[]>(readerKeys.queue, (current = []) =>
                typeof update === "function" ? update(current) : update,
            );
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
    const grouped = request.groupBy === "feed" && request.feedId === undefined;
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
    const acceptDetail = useCallback(
        (article: Article) => {
            const current = getArticles().find(
                (item) => item.id === article.id,
            );
            if (
                !current ||
                current.contentRevision <= article.contentRevision
            ) {
                return true;
            }
            void client.invalidateQueries(
                { queryKey: readerKeys.article(article.id) },
                { cancelRefetch: false },
            );
            return false;
        },
        [client, getArticles],
    );

    useLayoutEffect(() => {
        const article = detail.data;
        if (
            !article ||
            article.id !== route.routedArticleId ||
            changingCounters ||
            (appliedDetail.current === article &&
                fullContentLoadedIds.current.has(article.id)) ||
            !acceptDetail(article)
        ) {
            return;
        }
        appliedDetail.current = article;
        fullContentLoadedIds.current.add(article.id);
        reconcileArticleStates(client, [article]);
        setArticles((current) =>
            current.some((item) => item.id === article.id)
                ? current.map((item) =>
                      item.id === article.id
                          ? detailInQueue(article, item)
                          : item,
                  )
                : [article, ...current],
        );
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
        acceptDetail,
        detail.data,
        route.routedArticleId,
        listAnchor,
        changingCounters,
        route.articleContext,
        route.setArticleContext,
        client,
        setArticles,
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
        }
        const target = contextReturn.current;
        setArticles((current) =>
            current.filter(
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
        const candidates = appendUnseenArticles(
            [],
            pages.data.pages.flatMap((page) => page.articles),
        ).articles;
        const target = contextReturn.current;
        const returnTarget =
            target &&
            appRoutePath(target.route) === appRoutePath(route.readerRoute)
                ? target
                : null;
        reconcileArticleStates(client, candidates);
        const current = getArticles();
        // A grouped delivery replaces whole pairs in feed order. Keep locally
        // marked rows in place while they still belong to the delivered pair.
        const visibleIds =
            grouped && sameQueue && !reconcile
                ? new Set(current.map((article) => article.id))
                : null;
        const matchingCandidates = candidates.filter(
            (article) =>
                visibleIds?.has(article.id) ||
                articleMatchesState(article, route.readerRoute.state),
        );
        // The next matching headline is outside the cached pair after a read.
        if (
            grouped &&
            !sameQueue &&
            anchor === null &&
            matchingCandidates.length < candidates.length
        ) {
            void refetchPages({ cancelRefetch: false });
        }
        const prepared = new Map(
            current
                .filter((article) =>
                    fullContentLoadedIds.current.has(article.id),
                )
                .map((article) => [article.id, article]),
        );
        // Background deliveries retain the reading queue; explicit changes
        // apply its new contents and order.
        const reading =
            !reconcile && (route.routedArticleId !== null || sameQueue);
        const delivered = new Map(
            candidates.map((article) => [article.id, article]),
        );
        // Newer deliveries can push loaded articles past the refreshed pages without changing them.
        const refreshedThrough =
            pages.data.pages.at(-1)?.nextCursor === null
                ? current.length
                : current.findLastIndex((article) => delivered.has(article.id));
        // Articles another reader moved out of this view leave it; this
        // reader's own changes keep their place.
        const retained = sameQueue
            ? current.filter((article, index) => {
                  if (delivered.has(article.id) || index > refreshedThrough) {
                      return true;
                  }
                  if (route.readerRoute.state === "hidden") {
                      return article.id === route.routedArticleId;
                  }
                  return (
                      article.id === activeArticleId ||
                      !articleMatchesState(article, route.readerRoute.state)
                  );
              })
            : current;
        let next =
            !grouped && reading && (sameQueue || anchor === null)
                ? appendUnseenArticles(retained, matchingCandidates).articles
                : matchingCandidates.map((article) => {
                      const complete = prepared.get(article.id);
                      return complete
                          ? {
                                ...complete,
                                isRead: article.isRead,
                                isSaved: article.isSaved,
                            }
                          : article;
                  });
        next = articlesWithContextReturn(next, returnTarget);
        if (detail.data && route.routedArticleId === detail.data.id) {
            next = articlesWithContextReturn(next, {
                article: detail.data,
                index: current.findIndex(
                    (article) => article.id === detail.data.id,
                ),
            });
        }
        // A corrected story keeps its place, but its previous body is no longer valid.
        next = next.map((article) => {
            const fresh = delivered.get(article.id);
            if (!fresh) {
                return article;
            }
            if (fresh.contentRevision > article.contentRevision) {
                return fresh;
            }
            return withSubscription(article, fresh);
        });
        // A returning feed can contain fresh summaries for previously opened
        // articles. Only the bodies carried into this queue are ready to show.
        fullContentLoadedIds.current = new Set(
            next
                .filter(
                    (article) =>
                        readingMode === "expanded" ||
                        prepared.get(article.id)?.contentRevision ===
                            article.contentRevision ||
                        (article.id === detail.data?.id &&
                            detail.data.contentRevision ===
                                article.contentRevision),
                )
                .map((article) => article.id),
        );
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
        pages.isFetching,
        pages.isStale,
        refetchPages,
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
        client,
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

    const pendingPage = useRef<{
        key: string;
        promise: Promise<Article[]>;
    } | null>(null);
    const loadOlderArticles = useCallback((): Promise<Article[]> => {
        if (pendingPage.current?.key === requestKey) {
            return pendingPage.current.promise;
        }
        const cursor = pages.data?.pages.at(-1)?.nextCursor;
        if (!cursor || pages.isFetching) {
            return Promise.resolve([]);
        }
        const promise = (async () => {
            const before = getArticles();
            try {
                const { appended } = await firstUnseenArticlePage(
                    before,
                    cursor,
                    async () => {
                        if (latestRequestKey.current !== requestKey) {
                            return;
                        }
                        const result = await pages.fetchNextPage({
                            cancelRefetch: false,
                            throwOnError: true,
                        });
                        return {
                            candidates:
                                result.data?.pages
                                    .flatMap((page) => page.articles)
                                    .filter((article) =>
                                        articleMatchesState(
                                            article,
                                            route.readerRoute.state,
                                        ),
                                    ) ?? [],
                            nextCursor:
                                result.data?.pages.at(-1)?.nextCursor ?? null,
                        };
                    },
                );
                if (latestRequestKey.current !== requestKey) {
                    return [];
                }
                setArticles(
                    (current) =>
                        appendUnseenArticles(current, appended).articles,
                );
                return appended;
            } catch (error) {
                showToast(
                    `Could not load more articles: ${errorMessage(error)}`,
                );
                return [];
            }
        })();
        pendingPage.current = { key: requestKey, promise };
        void promise.finally(() => {
            if (pendingPage.current?.promise === promise) {
                pendingPage.current = null;
            }
        });
        return promise;
    }, [
        getArticles,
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
    const refreshQueue = useCallback(async () => {
        try {
            const result = await pages.refetch({
                cancelRefetch: false,
                throwOnError: true,
            });
            if (latestRequestKey.current !== requestKey) {
                return;
            }
            const candidates =
                result.data?.pages.flatMap((page) => page.articles) ?? [];
            reconcileArticleStates(client, candidates);
            setArticles(
                (current) =>
                    appendUnseenArticles(
                        current,
                        candidates.filter((article) =>
                            articleMatchesState(
                                article,
                                route.readerRoute.state,
                            ),
                        ),
                    ).articles,
            );
        } catch (error) {
            showToast(`Could not load more articles: ${errorMessage(error)}`);
        }
    }, [
        client,
        pages,
        requestKey,
        route.readerRoute.state,
        setArticles,
        showToast,
    ]);
    const mergeArticle = useCallback(
        (updated: Article) => {
            if (!acceptDetail(updated)) {
                return;
            }
            fullContentLoadedIds.current.add(updated.id);
            setArticles((current) =>
                current.map((article) =>
                    article.id === updated.id
                        ? {
                              ...detailInQueue(updated, article),
                              isRead: article.isRead,
                              isSaved: article.isSaved,
                          }
                        : article,
                ),
            );
        },
        [acceptDetail, setArticles],
    );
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
        setArticles,
        getArticles,
        loading,
        showLoading: loading && (route.route.kind !== "reader" || showLoading),
        loadedReaderRoute,
        loadingMore:
            pages.isFetchingNextPage || (articleReady && pages.isPending),
        error,
        nextCursor: pages.data?.pages.at(-1)?.nextCursor ?? null,
        activeArticleId,
        activeArticle: articles[activeArticleIndex] ?? null,
        activeArticleIndex,
        expandedKeyboardTargetId,
        queryRevision,
        fullContentLoadedIds,
        openingArticleIds,
        loadArticles,
        refreshQueue,
        loadOlderArticles,
        selectArticle,
        clearKeyboardTarget: () => setExpandedKeyboardTargetId(null),
        mergeArticle,
        preserveContextArticle: (article, index, returnRoute) => {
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
