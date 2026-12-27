import {
    type InfiniteData,
    type QueryObserverResult,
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
    type ArticlePage,
    articleMatchesState,
    groupsByFeed,
    type ReadingMode,
} from "../../../shared/types";
import { errorMessage } from "../../api/api";
import {
    articlePagesQuery,
    articleQuery,
    articleStates,
    expiredArticlePage,
    readerKeys,
} from "../../api/query";
import type { AppRouteController } from "../../app/route";
import { useDelayedPending } from "../../ui/loading";
import { useArticlePreload } from "./article-preload";
import { counterMutationsForFeed } from "./reader-data";
import {
    firstUnseenArticlePage,
    type QueuePosition,
    readerPageQuery,
    reconcileArticles,
    visibleStories,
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
    const { data: rows = [] } = useQuery<Article[]>({
        queryKey: readerKeys.queue,
        initialData: [] as Article[],
        queryFn: skipToken,
        // The queue retains list rows in reading order across deliveries.
        structuralSharing: false,
    });
    const flags = articleStates(client);
    const getArticles = useCallback(
        () => client.getQueryData<Article[]>(readerKeys.queue) ?? [],
        [client],
    );
    const [expanded, setExpanded] = useState(() => new Set<number>());
    const { articles, stories, collapsed } = useMemo(
        () => visibleStories(rows, expanded, route.routedArticleId),
        [rows, expanded, route.routedArticleId],
    );
    const getVisibleArticles = useCallback(
        () =>
            visibleStories(getArticles(), expanded, route.routedArticleId)
                .articles,
        [getArticles, expanded, route.routedArticleId],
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
        (QueuePosition & { route: ReaderRoute }) | null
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
        return flags.current(body ? detailInQueue(body, listed) : listed);
    }, [body, flags, listed]);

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
            setArticles([articleRow(flags.current(article)), ...getArticles()]);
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
        flags,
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

    // Next needs the same queue as the list before React renders the new page.
    // Either caller can arrive first. Apply each result only once.
    function applyPages(
        result: QueryObserverResult<InfiniteData<ArticlePage>>,
    ) {
        const previous = applied.current;
        const sameQueue = previous?.key === requestKey;
        const reset =
            sameQueue &&
            previous.reconciliationRevision !== reconciliationRevision;
        if (
            !result.data ||
            (sameQueue &&
                !reset &&
                previous.data === result.data &&
                previous.updatedAt === result.dataUpdatedAt)
        ) {
            return;
        }
        // A server event can replace the refetch awaited by an explicit change.
        if (reset && (result.isFetching || result.isStale)) {
            return;
        }
        const current = getArticles();
        const target = contextReturn.current;
        const returning =
            target &&
            appRoutePath(target.route) === appRoutePath(route.readerRoute);
        const index = current.findIndex(
            ({ id }) => id === route.routedArticleId,
        );
        const open = current[index];
        const extend =
            !sameQueue && route.routedArticleId !== null && anchor === null;
        const mode = extend
            ? "extend"
            : sameQueue && !reset
              ? "refresh"
              : "replace";
        const { articles, incomplete } = reconcileArticles(
            current,
            result.data.pages,
            request,
            mode,
            returning ? target : open ? { article: open, index } : null,
            flags.current,
        );
        applied.current = {
            key: requestKey,
            data: result.data,
            updatedAt: result.dataUpdatedAt,
            reconciliationRevision,
        };
        setArticles(articles);
        setLoadedReaderRoute(route.readerRoute);
        setDisplayedReadingMode(readingMode);
        if (returning) {
            contextReturn.current = null;
        }
        // An unread headline can fall outside a cached grouped pair.
        if (incomplete && !sameQueue && anchor === null) {
            void result.refetch({ cancelRefetch: false });
        }
    }

    // A scroll request can finish after the reader opens a different article.
    const latest = useRef({ requestKey, applyPages });
    useLayoutEffect(() => {
        latest.current = { requestKey, applyPages };
        if (route.view === "reader" && !changingCounters) {
            applyPages(pages);
        }
    });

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
    async function loadMoreArticles() {
        const options = { cancelRefetch: false };
        try {
            // Next checks for new deliveries. A collapsed member can become
            // the lead on refresh, but it was already in this queue.
            const page = await firstUnseenArticlePage(
                getArticles(),
                nextCursor,
                async (cursor) => {
                    let result = cursor
                        ? await pages.fetchNextPage(options)
                        : await pages.refetch(options);
                    if (
                        expiredArticlePage(result.error) &&
                        latest.current.requestKey === requestKey
                    ) {
                        result = await pages.refetch(options);
                    }
                    if (latest.current.requestKey !== requestKey) {
                        return;
                    }
                    if (result.isError) {
                        throw result.error;
                    }
                    latest.current.applyPages(result);
                    return {
                        articles: getVisibleArticles(),
                        nextCursor:
                            result.data?.pages.at(-1)?.nextCursor ?? null,
                    };
                },
            );
            return page.articles[0];
        } catch (error) {
            showToast(`Could not load more articles: ${errorMessage(error)}`);
            return;
        }
    }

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
        getArticles: getVisibleArticles,
        stories,
        collapsed,
        toggleStory: (id: number) => {
            const story = stories.get(id);
            if (!story) {
                return;
            }
            setExpanded((current) => {
                const next = new Set(current);
                for (const article of story.articles) {
                    if (story.expanded) {
                        next.delete(article.id);
                    } else {
                        next.add(article.id);
                    }
                }
                return next;
            });
        },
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
