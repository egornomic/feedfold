import {
    skipToken,
    useInfiniteQuery,
    useIsMutating,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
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
import { useArticlePreload } from "./article-preload";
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
    if (
        detail.feedId === listed.feedId ||
        !detail.memberships?.some(({ feedId }) => feedId === listed.feedId)
    ) {
        return detail;
    }
    const { feedId, feedTitle, folderId, memberships, hiddenByRuleIds } =
        listed;
    return {
        ...detail,
        feedId,
        feedTitle,
        folderId,
        memberships,
        hiddenByRuleIds,
    };
}

// Direct links and rule returns can precede their list. Keep only the row
// here so the query cache can release the body when the reader moves on.
function articleRow(article: Article): Article {
    return {
        ...article,
        feedContentHtml: null,
        contentHtml: null,
        aiSummary: null,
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
        // The queue retains list rows in reading order across deliveries.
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
        refetchInterval: ({ state }) => {
            const status = state.data?.extractionStatus;
            return status === "pending" || status === "processing"
                ? 2_000
                : false;
        },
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

    const activeArticleIndex = useMemo(
        () => articles.findIndex(({ id }) => id === route.routedArticleId),
        [articles, route.routedArticleId],
    );
    const listed = articles[activeArticleIndex];
    const outdated = !!(
        listed &&
        detail.data &&
        listed.contentRevision > detail.data.contentRevision
    );
    const body = outdated ? undefined : detail.data;
    const activeArticle = useMemo(() => {
        if (!listed) {
            return null;
        }
        return library.current(body ? detailInQueue(body, listed) : listed);
    }, [body, library, listed]);

    // A publisher can correct the story between the list and body requests.
    useEffect(() => {
        if (outdated && !detail.isFetching && !detail.isError) {
            void client.invalidateQueries(
                { queryKey: readerKeys.article(listed.id) },
                { cancelRefetch: false },
            );
        }
    }, [client, outdated, listed?.id, detail.isFetching, detail.isError]);

    useLayoutEffect(() => {
        const article = detail.data;
        if (!article || article.id !== route.routedArticleId) {
            return;
        }
        if (!listed) {
            setArticles([
                articleRow(library.current(article)),
                ...getArticles(),
            ]);
        }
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
        listed,
        setArticles,
        getArticles,
        library,
        detail.data,
        route.routedArticleId,
        listAnchor,
        route.articleContext,
        route.setArticleContext,
    ]);

    useLayoutEffect(() => {
        const returning =
            previousRouteKind.current === "article" &&
            route.route.kind === "reader";
        previousRouteKind.current = route.route.kind;
        if (!returning) {
            return;
        }
        setListAnchor({ phase: "unanchored" });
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
        const visibleIds =
            grouped && live ? new Set(current.map(({ id }) => id)) : null;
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
                    next.push(article);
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
                      route.routedArticleId,
                  )
                : current;
            next = appendUnseenArticles(retained, next);
        }
        // Preserve the open row even when a new filter or grouped pair
        // excludes it. The selected body is read separately from its query.
        const index = current.findIndex(
            ({ id }) => id === route.routedArticleId,
        );
        const open = current[index];
        next = articlesWithContextReturn(
            next,
            returnTarget ?? (open ? { article: open, index } : null),
        );
        next = next.map((row) => {
            const fresh = delivered.get(row.id);
            return fresh && fresh.contentRevision >= row.contentRevision
                ? fresh
                : library.current(row);
        });
        applied.current = {
            key: requestKey,
            data: pages.data,
            updatedAt: pages.dataUpdatedAt,
            reconciliationRevision,
        };
        setArticles(next);
        setLoadedReaderRoute(route.readerRoute);
        setDisplayedReadingMode(readingMode);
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
        anchor,
        grouped,
        requestKey,
        readingMode,
        route.view,
        route.routedArticleId,
        route.readerRoute,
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
    const articleReady = activeArticleIndex >= 0;
    const loading =
        route.routedArticleId !== null
            ? !articleReady && detail.isPending
            : pages.isPending;
    // With no selection the next article is the first row in the list.
    useArticlePreload(loading ? undefined : articles[activeArticleIndex + 1]);
    useArticlePreload(body ? articles[activeArticleIndex - 1] : undefined);
    useArticlePreload(body ? articles[activeArticleIndex + 2] : undefined);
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
        activeArticle,
        contentLoaded: !!body,
        contentError: !body && detail.error ? errorMessage(detail.error) : null,
        activeArticleIndex,
        listKey: applied.current?.key,
        loadArticles,
        loadMoreArticles,
        preserveContextArticle: (
            article: Article,
            index: number,
            returnRoute: ReaderRoute,
        ) => {
            contextReturn.current = {
                article: articleRow(article),
                index,
                route: returnRoute,
            };
        },
        invalidate: () => {
            void client.invalidateQueries({ queryKey: readerKeys.lists });
        },
        retryRoutedArticle: () => {
            void detail.refetch();
        },
    };
}
