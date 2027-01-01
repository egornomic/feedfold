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
    useReducer,
    useRef,
    useState,
} from "react";
import { toast } from "sonner";
import {
    appRoutePath,
    feedScope,
    type ReaderRoute,
    readerRoute,
} from "../../../shared/app-routes";
import {
    articleMatchesState,
    groupsByFeed,
} from "../../../shared/reading/query";
import type { AppSettings, Article, ArticlePage } from "../../../shared/types";
import { errorMessage } from "../../api/api-contract";
import { counterMutationsForFeed } from "../../library/article-edits";
import {
    articleStates,
    expiredArticlePage,
    readerKeys,
} from "../../library/cache";
import { articlePagesQuery } from "../../library/queries";
import type { ReadingMode } from "../../session/preferences";
import { useReaderPreferences } from "../../session/provider";
import { useDelayedPending } from "../../ui/loading";
import type { AppRouteController } from "../navigation/route";
import { storyGroups } from "./article/article-format";
import { useArticleDetail } from "./article-detail";
import { useArticlePreload } from "./article-preload";
import {
    firstUnseenArticlePage,
    type QueuePosition,
    readerPageQuery,
    reconcileArticles,
} from "./reader-state";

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

interface ArticleQueueOptions {
    route: AppRouteController;
    groupRelatedArticles: boolean;
    savedSettings: AppSettings | undefined;
}

export function useArticleQueue({
    route,
    groupRelatedArticles,
    savedSettings,
}: ArticleQueueOptions) {
    const readingMode = useReaderPreferences((state) => state.readingMode);
    const setReadingMode = useReaderPreferences(
        (state) => state.setReadingMode,
    );
    const client = useQueryClient();
    const [reconciliationRevision, reconcile] = useReducer(
        (revision: number) => revision + 1,
        0,
    );
    const { data: articles = [] } = useQuery<Article[]>({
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
    const setArticles = useCallback(
        (rows: Article[]) => {
            client.setQueryData(readerKeys.queue, rows);
        },
        [client],
    );
    const [displayed, setDisplayed] = useState<{
        route: ReaderRoute | null;
        readingMode: ReadingMode;
    }>({ route: null, readingMode });
    const { route: loadedReaderRoute, readingMode: displayedReadingMode } =
        displayed;
    const contextReturn = useRef<
        (QueuePosition & { route: ReaderRoute }) | null
    >(null);
    // A direct link loads its article first. Request the surrounding list
    // once the article identifies the feed, then keep it until the list opens.
    const [linkedArticle, setLinkedArticle] = useState(route.routedArticleId);
    const anchor = route.routedArticleId === null ? null : linkedArticle;
    const waitingForContext = anchor !== null && loadedReaderRoute === null;
    const applied = useRef<{
        key: string;
        data: unknown;
        updatedAt: number;
        reconciliationRevision: number;
    } | null>(null);
    const visitingArticle = useRef(false);

    const request = readerPageQuery(route.readerRoute, readingMode, anchor);
    const grouped = groupsByFeed(request);
    const changingCounters =
        useIsMutating(
            counterMutationsForFeed(
                route.routedArticleId === null ? request.feedId : null,
            ),
        ) > 0;
    const options = articlePagesQuery(request);
    const requestKey = JSON.stringify(options.queryKey);
    const pages = useInfiniteQuery({
        ...options,
        enabled:
            !waitingForContext && route.view === "reader" && !changingCounters,
    });

    // A cached group must not accept Shift+J while the new order loads.
    const stories = useMemo(
        () => storyGroups(groupRelatedArticles ? articles : []),
        [articles, groupRelatedArticles],
    );
    const activeArticleIndex = useMemo(
        () => articles.findIndex(({ id }) => id === route.routedArticleId),
        [articles, route.routedArticleId],
    );
    const listed = articles[activeArticleIndex];
    const detail = useArticleDetail(
        route.routedArticleId,
        listed,
        changingCounters,
    );

    useLayoutEffect(() => {
        const article = detail.body;
        if (!article || article.id !== route.routedArticleId) {
            return;
        }
        if (!listed) {
            setArticles([articleRow(flags.current(article)), ...getArticles()]);
        }
        if (!waitingForContext) {
            return;
        }
        const context = route.articleContext();
        const surrounding =
            context?.route ??
            readerRoute(
                feedScope(article.feedId),
                article.feedId === null
                    ? "saved"
                    : article.hiddenByRuleIds
                      ? "hidden"
                      : "all",
                "",
            );
        route.setArticleContext(surrounding, context?.articleIndex);
        setDisplayed({ route: surrounding, readingMode });
    }, [
        listed,
        setArticles,
        getArticles,
        flags,
        detail.body,
        route.routedArticleId,
        waitingForContext,
        readingMode,
        route.articleContext,
        route.setArticleContext,
    ]);

    useLayoutEffect(() => {
        // Settings and the rule editor can interrupt a visit. Only opening a
        // list ends it, even if the linked article never finished loading.
        if (route.route.kind === "article") {
            visitingArticle.current = true;
        }
        if (route.route.kind !== "reader" || !visitingArticle.current) {
            return;
        }
        visitingArticle.current = false;
        setLinkedArticle(null);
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
        setDisplayed({ route: route.readerRoute, readingMode });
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
            setReadingMode(displayedReadingMode);
            toast(
                `Could not change reading view: ${errorMessage(pages.error)}`,
            );
        }
    }, [
        pages.isError,
        pages.error,
        readingMode,
        displayedReadingMode,
        loadedReaderRoute,
        setReadingMode,
    ]);

    const nextCursor = pages.data?.pages.at(-1)?.nextCursor ?? null;
    async function loadMoreArticles() {
        const options = { cancelRefetch: false };
        try {
            // The final Next checks for missed deliveries. A reclaimed snapshot
            // also requires reopening the list before following another cursor.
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
                        articles: getArticles(),
                        nextCursor:
                            result.data?.pages.at(-1)?.nextCursor ?? null,
                    };
                },
            );
            return page.articles[0];
        } catch (error) {
            toast(`Could not load more articles: ${errorMessage(error)}`);
            return;
        }
    }

    const loadArticles = useCallback(async () => {
        await client.invalidateQueries({ queryKey: readerKeys.lists });
        reconcile();
    }, [client]);
    const previousSettings = useRef(savedSettings);
    useEffect(() => {
        const previous = previousSettings.current;
        previousSettings.current = savedSettings;
        if (!previous || !savedSettings) {
            return;
        }
        // A pending preference may be rejected. Reorder the queue only after the save.
        if (
            savedSettings.ordering !== previous.ordering ||
            savedSettings.sortDirection !== previous.sortDirection ||
            savedSettings.groupRelatedArticles !== previous.groupRelatedArticles
        ) {
            // Reopening a cached view would preserve its old reading sequence
            // and split newly grouped stories across unrelated articles.
            void client.resetQueries({
                queryKey: readerKeys.lists,
                type: "inactive",
            });
            void loadArticles();
        }
    }, [client, savedSettings, loadArticles]);

    const loading =
        route.routedArticleId !== null ? detail.pending : pages.isPending;
    // With no selection the next article is the first row in the list.
    useArticlePreload(loading ? undefined : articles[activeArticleIndex + 1]);
    useArticlePreload(
        detail.body ? articles[activeArticleIndex - 1] : undefined,
    );
    useArticlePreload(
        detail.body ? articles[activeArticleIndex + 2] : undefined,
    );
    const showLoading = useDelayedPending(
        loading && route.route.kind === "reader",
        requestKey,
    );
    const error =
        route.routedArticleId !== null
            ? listed
                ? null
                : detail.error
            : pages.error && !pages.data
              ? errorMessage(pages.error)
              : null;

    const hasMore = nextCursor !== null;
    const queueReady =
        pages.data !== undefined && applied.current?.key === requestKey;
    return {
        loadMoreError: pages.isFetchNextPageError,
        hasMore,
        // Next can join a pending page request. Only the final delivery
        // check needs the open article's queue to be established first.
        canCheckForMore: hasMore || (queueReady && !loading),
        readingMode: displayedReadingMode,
        articles,
        stories,
        activeStory: listed && stories.get(listed.id),
        getArticles,
        loading,
        showLoading: loading && (route.route.kind !== "reader" || showLoading),
        loadedReaderRoute,
        loadingMore: pages.isFetchingNextPage,
        error,
        activeArticle: detail.activeArticle,
        contentLoaded: !!detail.body,
        contentError: detail.error,
        activeArticleIndex,
        listKey: applied.current?.key,
        loadArticles,
        reconcile,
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
        retryRoutedArticle: detail.retry,
    };
}
