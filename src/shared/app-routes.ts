import type { ArticleState } from "./article-query.js";
import { xTimeline } from "./x.js";

export const ACCOUNT_PATHS = ["/login", "/join", "/onboarding"];

export const feedSourceTypes = ["rss", "youtube", "telegram", "x"] as const;
export type AddFeedSourceType = (typeof feedSourceTypes)[number];

export function parseFeedSourceType(value: string | null) {
    return feedSourceTypes.find((source) => source === value) ?? null;
}

export interface ReaderRoute {
    kind: "reader";
    scope: "all" | "feed" | "folder";
    scopeId: number | null;
    state: ArticleState;
    search: string;
}

interface ArticleRoute {
    kind: "article";
    articleId: number;
}

interface AddFeedRoute {
    kind: "add-feed";
    sourceUrl: string;
    sourceType?: AddFeedSourceType;
}

interface ManagementRoute {
    kind: "feeds" | "rules";
}

export type SettingsCategory =
    "appearance" | "reading" | "feeds" | "ai" | "account";

interface SettingsRoute {
    kind: "settings";
    category: SettingsCategory;
}

export type AppRoute =
    ReaderRoute | ArticleRoute | AddFeedRoute | ManagementRoute | SettingsRoute;

export const DEFAULT_READER_ROUTE: ReaderRoute = {
    kind: "reader",
    scope: "all",
    scopeId: null,
    state: "unread",
    search: "",
};

function normalizedBasePath(basePath: string): string {
    const withLeadingSlash = basePath.startsWith("/")
        ? basePath
        : `/${basePath}`;
    return withLeadingSlash === "/" ? "" : withLeadingSlash.replace(/\/+$/, "");
}

function positiveId(segment: string | undefined): number | null {
    if (!segment || !/^\d+$/.test(segment)) {
        return null;
    }
    const id = Number(segment);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function articleState(segment: string | undefined): ArticleState | null {
    if (
        segment === "unread" ||
        segment === "all" ||
        segment === "read" ||
        segment === "saved"
    ) {
        return segment;
    }
    return null;
}

function readerRoute(
    scope: ReaderRoute["scope"],
    scopeId: number | null,
    state: ArticleState,
    search: string,
): ReaderRoute {
    return { kind: "reader", scope, scopeId, state, search: search.trim() };
}

export function parseAppRoute(
    pathname: string,
    search: string,
    basePath: string,
): AppRoute {
    return matchAppRoute(pathname, search, basePath) ?? DEFAULT_READER_ROUTE;
}

export function matchAppRoute(
    pathname: string,
    search: string,
    basePath: string,
): AppRoute | null {
    const base = normalizedBasePath(basePath);
    if (pathname !== base && !pathname.startsWith(`${base}/`)) {
        return null;
    }

    const relativePath = pathname.slice(base.length).replace(/^\/+|\/+$/g, "");
    if (!relativePath) {
        return DEFAULT_READER_ROUTE;
    }
    const segments = relativePath.split("/");
    const params = new URLSearchParams(search);
    const query = params.get("q")?.trim() ?? "";

    if (relativePath === "rules/hidden") {
        const feedId = positiveId(params.get("feed") ?? undefined);
        if (feedId === null && params.has("feed")) {
            return null;
        }
        return readerRoute(
            feedId === null ? "all" : "feed",
            feedId,
            "hidden",
            query,
        );
    }

    if (segments[0] === "feeds" && segments[1] === "add") {
        if (segments.length === 2) {
            const sourceType = parseFeedSourceType(params.get("type"));
            return {
                kind: "add-feed",
                sourceUrl: "",
                ...(sourceType && { sourceType }),
            };
        }
        try {
            const sourceUrl = decodeURIComponent(segments.slice(2).join("/"));
            if (sourceUrl) {
                return {
                    kind: "add-feed",
                    sourceUrl: xTimeline(sourceUrl)?.profileUrl ?? sourceUrl,
                };
            }
        } catch {
            return null;
        }
    }

    if (segments[0] === "settings") {
        if (segments.length === 1) {
            return { kind: "settings", category: "appearance" };
        }
        const category = segments[1];
        if (
            segments.length === 2 &&
            (category === "appearance" ||
                category === "reading" ||
                category === "feeds" ||
                category === "ai" ||
                category === "account")
        ) {
            return { kind: "settings", category };
        }
    }

    if (segments.length === 1) {
        const [page] = segments;
        if (page === "feeds" || page === "rules") {
            return { kind: page };
        }
    }

    if (segments[0] === "articles" && segments.length === 2) {
        const state = articleState(segments[1]);
        if (state) {
            return readerRoute("all", null, state, query);
        }
        const id = positiveId(segments[1]);
        if (id !== null) {
            return { kind: "article", articleId: id };
        }
    }

    if (
        (segments[0] === "feeds" || segments[0] === "folders") &&
        segments.length === 3
    ) {
        const id = positiveId(segments[1]);
        const state = articleState(segments[2]);
        if (id !== null && state) {
            return readerRoute(
                segments[0] === "feeds" ? "feed" : "folder",
                id,
                state,
                query,
            );
        }
    }

    return null;
}

export function appRoutePath(route: AppRoute): string {
    if (route.kind === "article") {
        return `/articles/${route.articleId}`;
    }
    if (route.kind === "add-feed") {
        return route.sourceUrl
            ? `/feeds/add/${encodeURIComponent(route.sourceUrl)}`
            : route.sourceType
              ? `/feeds/add?type=${route.sourceType}`
              : "/feeds/add";
    }
    if (route.kind === "settings") {
        return route.category === "appearance"
            ? "/settings"
            : `/settings/${route.category}`;
    }
    if (route.kind !== "reader") {
        return `/${route.kind}`;
    }

    const query = new URLSearchParams();
    let path: string;
    if (route.state === "hidden") {
        path = "/rules/hidden";
        if (route.scope === "feed" && route.scopeId !== null) {
            query.set("feed", String(route.scopeId));
        }
    } else {
        path =
            route.scope === "all"
                ? `/articles/${route.state}`
                : `/${route.scope === "feed" ? "feeds" : "folders"}/${route.scopeId}/${route.state}`;
    }
    if (route.search.trim()) {
        query.set("q", route.search.trim());
    }
    const queryString = query.toString();
    return queryString ? `${path}?${queryString}` : path;
}

export function routeAfterFeedDeletion(
    currentRoute: AppRoute,
    readerRoute: ReaderRoute,
    feedId: number,
): ReaderRoute | null {
    const nextRoute =
        readerRoute.scope === "feed" && readerRoute.scopeId === feedId
            ? { ...readerRoute, scope: "all" as const, scopeId: null }
            : readerRoute;
    if (currentRoute.kind === "article") {
        return nextRoute;
    }
    return currentRoute.kind === "reader" &&
        appRoutePath(currentRoute) !== appRoutePath(nextRoute)
        ? nextRoute
        : null;
}

export function appRouteUrl(route: AppRoute, basePath: string): string {
    return `${normalizedBasePath(basePath)}${appRoutePath(route)}`;
}

export type AppView = "reader" | "feeds" | "rules" | "settings";
