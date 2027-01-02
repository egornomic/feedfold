import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
    type AppRoute,
    type AppView,
    appRoutePath,
    DEFAULT_READER_ROUTE,
    parseAppRoute,
    type ReaderRoute,
} from "../../../shared/app-routes";
import { youtubeConnectionResult } from "../../../shared/youtube-sync";
import { appBasePath, appUrl } from "../../platform/app-url";
import { routeUrl } from "../../platform/route-url";
import type { ArticleFilter } from "../../session/preferences";
import type { RuleFormDraft } from "../rules/rule-draft";

interface AppHistoryState {
    feedfold?: true;
    returnTo?: string;
    returnsWithBack?: boolean;
    articleIndex?: number;
}

function historyState(): AppHistoryState {
    return (window.history.state ?? {}) as AppHistoryState;
}

function readerRouteFromReturnPath(
    path: string | undefined,
): ReaderRoute | null {
    if (!path) {
        return null;
    }

    const url = new URL(appUrl(path), window.location.origin);
    const route = parseAppRoute(url.pathname, url.search, appBasePath);
    return route.kind === "reader" ? route : null;
}

export type AppRouteController = ReturnType<typeof useAppRoute>;
type HistoryMode = "push" | "replace";

// Only the in-memory page owns the selected text and article. The URL and
// browser history carry the return path without storing article content.
type Screen = AppRoute | { kind: "rules"; draft: RuleFormDraft };

function managementParent(route: Screen) {
    if (route.kind === "add-feed") {
        return "feeds";
    }
    return route.kind === "reader" && route.state === "hidden" ? "rules" : null;
}

function locationFor(route: Screen, previous: ReaderRoute) {
    if (route.kind === "reader") {
        return { route, readerRoute: route };
    }
    const from =
        route.kind === "article"
            ? readerRouteFromReturnPath(historyState().returnTo)
            : null;
    return { route, readerRoute: from ?? previous };
}

export function startupRoute(filter: ArticleFilter): AppRoute {
    const route = parseAppRoute(
        window.location.pathname,
        window.location.search,
        appBasePath,
    );
    // Explicit article, feed and folder links already specify their filter.
    return route === DEFAULT_READER_ROUTE ? { ...route, state: filter } : route;
}

export function useAppRoute(filter: ArticleFilter) {
    const [location, setLocation] = useState(() => {
        const route = startupRoute(filter);
        return locationFor(route, {
            ...DEFAULT_READER_ROUTE,
            state: route.kind === "article" ? "all" : filter,
        });
    });
    const { route, readerRoute } = location;
    // The address and keyboard commands advance immediately, even while
    // React keeps the previous screen visible during a page transition.
    const latest = useRef(location);
    const [pending, startTransition] = useTransition();

    const applyRoute = useCallback((nextRoute: Screen) => {
        const next = locationFor(nextRoute, latest.current.readerRoute);
        latest.current = next;
        startTransition(() => setLocation(next));
    }, []);

    const visit = useCallback(
        (next: Screen, mode: HistoryMode, state: AppHistoryState) => {
            const url = routeUrl(next);
            if (url === window.location.pathname + window.location.search) {
                return;
            }
            const data = { ...state, feedfold: true };
            if (mode === "replace") {
                window.history.replaceState(data, "", url);
            } else {
                window.history.pushState(data, "", url);
            }
            applyRoute(next);
        },
        [applyRoute],
    );

    const navigate = useCallback(
        (next: AppRoute, mode: HistoryMode = "push", articleIndex?: number) => {
            const from = latest.current;
            const parent = managementParent(from.route);
            const nextParent = managementParent(next);
            if (parent && nextParent === parent) {
                visit(next, "replace", historyState());
                return;
            }
            if (next.kind === parent && historyState().returnsWithBack) {
                window.history.back();
                return;
            }
            const state: AppHistoryState = {};
            if (nextParent) {
                state.returnsWithBack =
                    mode === "push" && from.route.kind === nextParent;
            } else if (next.kind === "article") {
                state.returnTo = appRoutePath(from.readerRoute);
                state.returnsWithBack =
                    mode === "push"
                        ? from.route.kind === "reader"
                        : from.route.kind === "article" &&
                          historyState().returnsWithBack === true;
                if (articleIndex !== undefined && articleIndex >= 0) {
                    state.articleIndex = articleIndex;
                }
            }
            visit(next, mode, state);
        },
        [visit],
    );

    useEffect(() => {
        const parsed = startupRoute(filter);
        const url = new URL(routeUrl(parsed), window.location.origin);
        if (parsed.kind === "settings" && parsed.category === "feeds") {
            const result = youtubeConnectionResult(window.location.search);
            if (result) {
                url.searchParams.set("youtube", result);
            }
        }
        window.history.replaceState(
            { ...historyState(), feedfold: true },
            "",
            `${url.pathname}${url.search}`,
        );
        const restoreRoute = () => {
            applyRoute(startupRoute(filter));
        };
        window.addEventListener("popstate", restoreRoute);
        return () => window.removeEventListener("popstate", restoreRoute);
    }, [applyRoute, filter]);

    const setArticleContext = useCallback(
        (nextReaderRoute: ReaderRoute, articleIndex?: number) => {
            const previous = historyState();
            const returnTo = appRoutePath(nextReaderRoute);
            const nextState: AppHistoryState = {
                ...previous,
                feedfold: true,
                returnTo,
                returnsWithBack:
                    previous.returnsWithBack === true &&
                    previous.returnTo === returnTo,
                ...(articleIndex === undefined ? {} : { articleIndex }),
            };
            window.history.replaceState(nextState, "");
            const next = { ...latest.current, readerRoute: nextReaderRoute };
            latest.current = next;
            setLocation(next);
        },
        [],
    );

    const navigateToView = useCallback(
        (nextView: AppView) => {
            navigate(
                nextView === "reader"
                    ? latest.current.readerRoute
                    : nextView === "settings"
                      ? { kind: "settings", category: "appearance" }
                      : { kind: nextView },
            );
        },
        [navigate],
    );

    const openRulesFromArticle = useCallback(
        (draft: RuleFormDraft) => {
            const from = latest.current.route.kind;
            visit(
                { kind: "rules", draft },
                from === "reader" ? "push" : "replace",
                {
                    returnTo: appRoutePath(draft.returnRoute),
                    returnsWithBack:
                        from === "reader" ||
                        (from === "article" &&
                            historyState().returnsWithBack === true),
                },
            );
        },
        [visit],
    );

    const returnToContextArticle = useCallback(
        (articleId: number, returnRoute: ReaderRoute) => {
            const returnTo = appRoutePath(returnRoute);
            const previous = historyState();
            visit({ kind: "article", articleId }, "replace", {
                returnTo,
                returnsWithBack:
                    previous.returnTo === returnTo &&
                    previous.returnsWithBack === true,
            });
        },
        [visit],
    );

    const returnToArticleList = useCallback(() => {
        const state = historyState();
        if (state.feedfold && state.returnTo && state.returnsWithBack) {
            window.history.back();
            return;
        }
        const returnRoute = readerRouteFromReturnPath(state.returnTo);
        navigate(returnRoute ?? latest.current.readerRoute, "replace");
    }, [navigate]);

    const articleContext = useCallback(() => {
        const contextRoute = readerRouteFromReturnPath(historyState().returnTo);
        if (!contextRoute) {
            return null;
        }
        const { articleIndex } = historyState();
        return {
            route: contextRoute,
            ...(articleIndex === undefined ? {} : { articleIndex }),
        };
    }, []);

    const view: AppView =
        route.kind === "article"
            ? "reader"
            : route.kind === "add-feed"
              ? "feeds"
              : route.kind;
    return {
        route,
        readerRoute,
        view,
        pending,
        routedArticleId: route.kind === "article" ? route.articleId : null,
        navigate,
        navigateToView,
        setArticleContext,
        ruleDraft: "draft" in route ? route.draft : null,
        openRulesFromArticle,
        returnToContextArticle,
        returnToArticleList,
        articleContext,
        current: useCallback(() => latest.current.route, []),
    };
}
