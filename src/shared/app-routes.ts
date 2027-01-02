import type { ArticleState } from "./reading/query.js";
import { xTimeline } from "./x.js";

export const ACCOUNT_PATHS = ["/login", "/join", "/onboarding"];

export const feedSourceTypes = ["rss", "youtube", "telegram", "x"] as const;
export type AddFeedSourceType = (typeof feedSourceTypes)[number];

export function parseFeedSourceType(value: string | null) {
    return feedSourceTypes.find((source) => source === value) ?? null;
}

export type ReaderScope =
    | { scope: "all"; scopeId: null }
    | { scope: "feed" | "folder"; scopeId: number };

export const ALL_FEEDS = { scope: "all", scopeId: null } as const;

export function feedScope(id: number | null): ReaderScope {
    return id === null ? ALL_FEEDS : { scope: "feed", scopeId: id };
}

export type ReaderRoute = ReaderScope & {
    kind: "reader";
    state: ArticleState;
    search: string;
};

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

const settingsCategories = [
    "appearance",
    "reading",
    "feeds",
    "ai",
    "account",
] as const;
export type SettingsCategory = (typeof settingsCategories)[number];

interface SettingsRoute {
    kind: "settings";
    category: SettingsCategory;
}

export type AppRoute =
    ReaderRoute | ArticleRoute | AddFeedRoute | ManagementRoute | SettingsRoute;

export const DEFAULT_READER_ROUTE: ReaderRoute = {
    kind: "reader",
    ...ALL_FEEDS,
    state: "unread",
    search: "",
};

function normalizedBasePath(basePath: string): string {
    const withLeadingSlash = basePath.startsWith("/")
        ? basePath
        : `/${basePath}`;
    return withLeadingSlash === "/" ? "" : withLeadingSlash.replace(/\/+$/, "");
}

function positiveId(segment: string | null | undefined): number | null {
    if (!segment || !/^\d+$/.test(segment)) {
        return null;
    }
    const id = Number(segment);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const articleStates = ["unread", "all", "read", "saved"] as const;

function articleState(segment: string | undefined) {
    return articleStates.find((state) => state === segment);
}

function addFeedRoute(
    path: string,
    params: URLSearchParams,
): AddFeedRoute | null {
    if (path === "feeds/add") {
        const sourceType = parseFeedSourceType(params.get("type"));
        return {
            kind: "add-feed",
            sourceUrl: "",
            ...(sourceType && { sourceType }),
        };
    }
    try {
        const sourceUrl = decodeURIComponent(path.slice("feeds/add/".length));
        return {
            kind: "add-feed",
            sourceUrl: xTimeline(sourceUrl)?.profileUrl ?? sourceUrl,
        };
    } catch {
        return null;
    }
}

export function readerRoute(
    target: ReaderScope,
    state: ArticleState,
    search: string,
): ReaderRoute {
    return { ...target, kind: "reader", state, search: search.trim() };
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
    const params = new URLSearchParams(search);
    const query = params.get("q") ?? "";

    switch (relativePath) {
        case "feeds":
        case "rules":
            return { kind: relativePath };
        case "rules/hidden": {
            const feedId = positiveId(params.get("feed"));
            if (feedId === null && params.has("feed")) {
                return null;
            }
            return readerRoute(feedScope(feedId), "hidden", query);
        }
    }

    const segments = relativePath.split("/");
    const [page, target, filter] = segments;
    if (page === "feeds" && target === "add") {
        return addFeedRoute(relativePath, params);
    }
    if (page === "settings" && filter === undefined) {
        const category = settingsCategories.find(
            (item) => item === (target ?? "appearance"),
        );
        return category ? { kind: "settings", category } : null;
    }
    return matchReaderPath(segments, query);
}

function matchReaderPath(
    segments: string[],
    query: string,
): ReaderRoute | ArticleRoute | null {
    if (segments.length > 3) {
        return null;
    }
    const [page, target, filter] = segments;
    if (page === "articles" && filter === undefined) {
        const state = articleState(target);
        if (state) {
            return readerRoute(ALL_FEEDS, state, query);
        }
        const articleId = positiveId(target);
        return articleId === null ? null : { kind: "article", articleId };
    }
    if (page !== "feeds" && page !== "folders") {
        return null;
    }
    const scopeId = positiveId(target);
    const state = articleState(filter);
    if (scopeId === null || !state) {
        return null;
    }
    return readerRoute(
        { scope: page === "feeds" ? "feed" : "folder", scopeId },
        state,
        query,
    );
}

export function appRoutePath(route: AppRoute): string {
    switch (route.kind) {
        case "article":
            return `/articles/${route.articleId}`;
        case "add-feed":
            if (route.sourceUrl) {
                return `/feeds/add/${encodeURIComponent(route.sourceUrl)}`;
            }
            return route.sourceType
                ? `/feeds/add?type=${route.sourceType}`
                : "/feeds/add";
        case "settings":
            return route.category === "appearance"
                ? "/settings"
                : `/settings/${route.category}`;
        case "feeds":
        case "rules":
            return `/${route.kind}`;
    }

    return readerPath(route);
}

function readerPath(route: ReaderRoute) {
    const query = new URLSearchParams();
    let path: string;
    if (route.state === "hidden") {
        path = "/rules/hidden";
        if (route.scope === "feed") {
            query.set("feed", String(route.scopeId));
        }
    } else if (route.scope === "all") {
        path = `/articles/${route.state}`;
    } else {
        const page = route.scope === "feed" ? "feeds" : "folders";
        path = `/${page}/${route.scopeId}/${route.state}`;
    }
    if (route.search.trim()) {
        query.set("q", route.search.trim());
    }
    const queryString = query.toString();
    return queryString ? `${path}?${queryString}` : path;
}

export function appRouteUrl(route: AppRoute, basePath: string): string {
    return `${normalizedBasePath(basePath)}${appRoutePath(route)}`;
}

export type AppView = "reader" | "feeds" | "rules" | "settings";
