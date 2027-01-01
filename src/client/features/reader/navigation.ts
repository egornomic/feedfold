import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import {
    type AddFeedSourceType,
    type AppView,
    appRoutePath,
    readerRoute as listRoute,
    type ReaderRoute,
    type ReaderScope,
} from "../../../shared/app-routes";
import type { ArticleState } from "../../../shared/reading/query";
import { counterMutationsForFeed } from "../../library/article-edits";
import { articlePagesQuery } from "../../library/queries";
import {
    currentArticleFilter,
    type ReadingMode,
} from "../../session/preferences";
import {
    useInterfaceState,
    useReaderPreferences,
} from "../../session/provider";
import { usePreloadOnIntent } from "../../ui/loading";
import type { Destination } from "../navigation/jump";
import { useAppRoute } from "../navigation/route";
import { readerPageQuery } from "./reader-state";

export type ReaderNavigation = ReturnType<typeof useReaderNavigation>;

export function useReaderNavigation() {
    const readingMode = useReaderPreferences((state) => state.readingMode);
    const articleFilters = useReaderPreferences(
        (state) => state.articleFilters,
    );
    const filter = currentArticleFilter({ readingMode, articleFilters });
    const route = useAppRoute(filter);
    const setReadingMode = useReaderPreferences(
        (state) => state.setReadingMode,
    );
    const setSearchOpen = useInterfaceState((state) => state.setSearchOpen);
    const rememberDestination = useReaderPreferences(
        (state) => state.rememberDestination,
    );
    const { scope, scopeId } = route.readerRoute;
    useEffect(() => {
        if (scopeId !== null) {
            rememberDestination(`${scope}:${scopeId}`);
        }
    }, [rememberDestination, scope, scopeId]);

    const setNavOpen = useInterfaceState((state) => state.setNavOpen);
    const { current, navigate, readerRoute } = route;
    const client = useQueryClient();
    const onIntent = usePreloadOnIntent();
    const prepareScope = useCallback(
        (target: ReaderRoute, speculative: boolean) => {
            const query = readerPageQuery(target, readingMode);
            if (client.isMutating(counterMutationsForFeed(query.feedId))) {
                return;
            }
            const options = articlePagesQuery(query);
            if (!client.getQueryData(options.queryKey)) {
                void client.prefetchInfiniteQuery(
                    speculative ? { ...options, retry: false } : options,
                );
            }
        },
        [client, readingMode],
    );

    const selectScope = useCallback(
        (
            target: ReaderScope,
            state: ArticleState = filter,
            search = readerRoute.search,
        ) => {
            const next = listRoute(target, state, search);
            if (appRoutePath(current()) !== appRoutePath(next)) {
                prepareScope(next, false);
                navigate(next);
            }
            setNavOpen(false);
        },
        [
            current,
            filter,
            navigate,
            prepareScope,
            readerRoute.search,
            setNavOpen,
        ],
    );

    const scopeButton = useCallback(
        (target: ReaderScope, state: ArticleState = filter) => ({
            ...onIntent(() =>
                prepareScope(
                    listRoute(target, state, readerRoute.search),
                    true,
                ),
            ),
            onClick: () => selectScope(target, state),
        }),
        [filter, onIntent, prepareScope, readerRoute.search, selectScope],
    );

    function searchArticles(search: string) {
        navigate({ ...readerRoute, search: search.trim() });
    }

    function jumpTo({ scope, id }: Destination) {
        setSearchOpen(false);
        selectScope({ scope, scopeId: id }, filter, "");
    }

    function navigateToView(view: AppView) {
        route.navigateToView(view);
        setNavOpen(false);
    }

    function addSubscription(sourceType?: AddFeedSourceType) {
        navigate({
            kind: "add-feed",
            sourceUrl: "",
            ...(sourceType && { sourceType }),
        });
        setNavOpen(false);
    }

    const changeReadingMode = useCallback(
        (mode: ReadingMode) => {
            const target = current();
            // Keep explicit links intact. Only Grouped defaults to All.
            const nextFilter =
                articleFilters[mode] ??
                (readingMode === "grouped" && readerRoute.state === filter
                    ? "unread"
                    : readerRoute.state);
            if (
                mode !== readingMode &&
                (readerRoute.state === "all" ||
                    readerRoute.state === "unread") &&
                readerRoute.state !== nextFilter
            ) {
                const next = { ...readerRoute, state: nextFilter };
                if (target.kind === "article") {
                    route.setArticleContext(next);
                } else if (target.kind === "reader") {
                    navigate(next, "replace");
                }
            }
            setReadingMode(mode);
        },
        [
            articleFilters,
            current,
            filter,
            navigate,
            readerRoute,
            route.setArticleContext,
            readingMode,
            setReadingMode,
        ],
    );

    return {
        ...route,
        navigateToView,
        selectScope,
        scopeButton,
        jumpTo,
        searchArticles,
        addSubscription,
        changeReadingMode,
    };
}
