import { describe, expect, it } from "vitest";
import {
  type AppRoute,
  appRoutePath,
  appRouteUrl,
  DEFAULT_READER_ROUTE,
  matchAppRoute,
  parseAppRoute,
  routeAfterFeedDeletion,
} from "../../src/shared/app-routes.js";

const BASE_PATH = "/";

describe("application routes", () => {
  it.each([
    [{ kind: "feeds" }, "/feeds"],
    [{ kind: "add-feed", sourceUrl: "" }, "/feeds/add"],
    [{ kind: "add-feed", sourceUrl: "", sourceType: "rss" }, "/feeds/add?type=rss"],
    [{ kind: "add-feed", sourceUrl: "", sourceType: "youtube" }, "/feeds/add?type=youtube"],
    [{ kind: "add-feed", sourceUrl: "", sourceType: "telegram" }, "/feeds/add?type=telegram"],
    [{ kind: "add-feed", sourceUrl: "", sourceType: "x" }, "/feeds/add?type=x"],
    [
      { kind: "add-feed", sourceUrl: "https://example.com/feed.xml?format=rss#latest" },
      "/feeds/add/https%3A%2F%2Fexample.com%2Ffeed.xml%3Fformat%3Drss%23latest",
    ],
    [{ kind: "rules" }, "/rules"],
    [{ kind: "settings", category: "appearance" }, "/settings"],
    [{ kind: "settings", category: "reading" }, "/settings/reading"],
    [{ kind: "settings", category: "feeds" }, "/settings/feeds"],
    [{ kind: "settings", category: "ai" }, "/settings/ai"],
    [{ kind: "settings", category: "account" }, "/settings/account"],
    [
      { kind: "reader", scope: "all", scopeId: null, state: "saved", search: "" },
      "/articles/saved",
    ],
    [
      { kind: "reader", scope: "folder", scopeId: 42, state: "read", search: "sqlite wal" },
      "/folders/42/read?q=sqlite+wal",
    ],
    [{ kind: "reader", scope: "feed", scopeId: 7, state: "all", search: "" }, "/feeds/7/all"],
    [{ kind: "reader", scope: "all", scopeId: null, state: "hidden", search: "" }, "/rules/hidden"],
    [
      { kind: "reader", scope: "feed", scopeId: 7, state: "hidden", search: "news" },
      "/rules/hidden?feed=7&q=news",
    ],
    [{ kind: "article", articleId: 123 }, "/articles/123"],
  ] satisfies Array<[AppRoute, string]>)("round-trips %#", (route, path) => {
    expect(appRoutePath(route)).toBe(path);
    const url = new URL(appRouteUrl(route, BASE_PATH), "https://example.test");
    expect(parseAppRoute(url.pathname, url.search, BASE_PATH)).toEqual(route);
  });

  it("uses the canonical unread page for the app root and malformed paths", () => {
    expect(parseAppRoute("/", "", BASE_PATH)).toEqual(DEFAULT_READER_ROUTE);
    expect(parseAppRoute("/articles/0", "", BASE_PATH)).toEqual(DEFAULT_READER_ROUTE);
    expect(parseAppRoute("/folders/nope/all", "", BASE_PATH)).toEqual(DEFAULT_READER_ROUTE);
    expect(parseAppRoute("/feeds/7/unknown", "", BASE_PATH)).toEqual(DEFAULT_READER_ROUTE);
    expect(parseAppRoute("/another-app/settings", "", BASE_PATH)).toEqual(DEFAULT_READER_ROUTE);
  });

  it("distinguishes supported paths from missing pages at the root and demo base", () => {
    expect(matchAppRoute("/", "", "/")).toEqual(DEFAULT_READER_ROUTE);
    expect(matchAppRoute("/demo/", "", "/demo/")).toEqual(DEFAULT_READER_ROUTE);
    expect(matchAppRoute("/demo/articles/123", "", "/demo/")).toEqual({
      kind: "article",
      articleId: 123,
    });
    for (const pathname of [
      "/does-not-exist",
      "/assets/missing.js",
      "/articles/0",
      "/articles/hidden",
      "/folders/7/hidden",
      "/feeds/7/hidden",
      "/feeds/add/%ZZ",
    ]) {
      expect(matchAppRoute(pathname, "", "/")).toBeNull();
      expect(matchAppRoute(`/demo${pathname}`, "", "/demo/")).toBeNull();
    }
    expect(matchAppRoute("/articles/unread", "", "/demo/")).toBeNull();
    expect(matchAppRoute("/rules/hidden", "?feed=0", "/")).toBeNull();
  });

  it("keeps submitted search only on collection routes", () => {
    expect(parseAppRoute("/feeds/9/unread", "?q=%20AI%20agents%20", BASE_PATH)).toEqual({
      kind: "reader",
      scope: "feed",
      scopeId: 9,
      state: "unread",
      search: "AI agents",
    });
    expect(parseAppRoute("/settings", "?q=ignored", BASE_PATH)).toEqual({
      kind: "settings",
      category: "appearance",
    });
    expect(parseAppRoute("/articles/8", "?q=ignored", BASE_PATH)).toEqual({
      kind: "article",
      articleId: 8,
    });
  });

  it("opens a shared X subscription link at its public profile address", () => {
    const old = encodeURIComponent("https://xcopy.uk/banteg/with_replies/rss");
    const route = parseAppRoute(`/feeds/add/${old}`, "", BASE_PATH);
    expect(route).toEqual({ kind: "add-feed", sourceUrl: "https://x.com/banteg" });
    expect(decodeURIComponent(appRoutePath(route))).toBe("/feeds/add/https://x.com/banteg");
  });

  it("accepts an unescaped feed URL across the remaining path", () => {
    expect(parseAppRoute("/feeds/add/https://example.com/news/feed.xml", "", BASE_PATH)).toEqual({
      kind: "add-feed",
      sourceUrl: "https://example.com/news/feed.xml",
    });
  });

  it("keeps the feeds management page open after deleting a subscription", () => {
    expect(routeAfterFeedDeletion({ kind: "feeds" }, DEFAULT_READER_ROUTE, 7)).toBeNull();
  });

  it("leaves reader routes only when the deleted feed invalidates the page", () => {
    const selectedFeedRoute = {
      kind: "reader",
      scope: "feed",
      scopeId: 7,
      state: "saved",
      search: "sqlite",
    } satisfies AppRoute;

    expect(routeAfterFeedDeletion(selectedFeedRoute, selectedFeedRoute, 7)).toEqual({
      kind: "reader",
      scope: "all",
      scopeId: null,
      state: "saved",
      search: "sqlite",
    });
    const hidden = { ...selectedFeedRoute, state: "hidden" } as const;
    expect(routeAfterFeedDeletion(hidden, hidden, 7)).toEqual({
      ...DEFAULT_READER_ROUTE,
      state: "hidden",
      search: "sqlite",
    });
    expect(routeAfterFeedDeletion(DEFAULT_READER_ROUTE, DEFAULT_READER_ROUTE, 7)).toBeNull();
  });
});
