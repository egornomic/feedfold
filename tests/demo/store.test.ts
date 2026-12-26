import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api as demoApi } from "../../src/demo/api.js";
import { DEMO_RELEASE_ARTICLE_ID } from "../../src/demo/fixtures.js";
import { DemoStore } from "../../src/demo/store.js";
import { createStressData } from "../../src/demo/worst-case.js";

const DEMO_NOW = new Date("2026-08-12T12:00:00.000Z");

describe("static demo data", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows long and right-to-left headlines in the worst-case unread feed", () => {
    const store = new DemoStore(DEMO_NOW, createStressData("worst", DEMO_NOW));
    const { articles } = store.articles({ state: "unread" });
    expect(articles.some(({ title }) => title.length > 200)).toBe(true);
    expect(articles.some(({ title }) => /\p{Script=Arabic}/u.test(title))).toBe(true);
    expect(store.bootstrap().counts.unread).toBe(articles.length);
  });

  it("exports subscriptions as valid OPML with their exact titles and URLs", () => {
    const store = new DemoStore(DEMO_NOW);
    store.invoke("updateFeed", {
      id: 1,
      input: { title: 'News & "ideas" <today>', feedUrl: "https://example.test/rss?a=1&b=2" },
    });
    const { window } = new JSDOM();
    vi.stubGlobal("document", window.document);
    vi.stubGlobal("XMLSerializer", window.XMLSerializer);
    const dom = new JSDOM(store.invoke("exportOpml", undefined), {
      contentType: "application/xml",
    });
    try {
      expect(dom.window.document.documentElement.tagName).toBe("opml");
      const exported = [...dom.window.document.querySelectorAll("outline")].map((outline) => ({
        title: outline.getAttribute("title"),
        text: outline.getAttribute("text"),
        feedUrl: outline.getAttribute("xmlUrl"),
      }));
      expect(exported).toEqual(
        store.bootstrap().feeds.map((feed) => ({
          title: feed.title,
          text: feed.title,
          feedUrl: feed.feedUrl,
        })),
      );
    } finally {
      dom.window.close();
      window.close();
    }
  });

  it("serves reader data without making a backend request", async () => {
    const fetch = vi.fn(() => Promise.reject(new Error("The network should not be used.")));
    vi.stubGlobal("fetch", fetch);

    await expect(demoApi.session()).resolves.toEqual({
      id: "demo",
      username: "demo",
      hasPassword: false,
    });
    await expect(demoApi.bootstrap()).resolves.toMatchObject({
      counts: { unread: 15, saved: 1, all: 17 },
      capabilities: { manualRefresh: true },
    });
    await expect(demoApi.authConfig()).resolves.toEqual({
      registrationAvailable: false,
      registrationMode: "closed",
      passkeysAvailable: false,
    });
    await expect(demoApi.passkeys()).resolves.toEqual({ passkeys: [], hasPassword: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("records a refresh only for selected active subscriptions", () => {
    const store = new DemoStore(DEMO_NOW);
    store.invoke("updateFeed", { id: 2, input: { paused: true } });
    const before = new Map(store.bootstrap().feeds.map((feed) => [feed.id, feed.lastSuccessAt]));
    expect(store.invoke("refresh", { feedIds: [1, 2] }).requested).toBe(1);
    const updated = store
      .bootstrap()
      .feeds.filter((feed) => feed.lastSuccessAt !== before.get(feed.id));
    expect(updated.map((feed) => feed.id)).toEqual([1]);
  });

  it("keeps reader filters and counts in sync with article actions", () => {
    const store = new DemoStore(DEMO_NOW);

    expect(store.invoke("bootstrap", undefined).counts).toEqual({
      unread: 15,
      saved: 1,
      all: 17,
    });
    expect(store.invoke("articles", {}).articles).toHaveLength(15);
    expect(store.invoke("articles", { state: "saved" }).articles).toHaveLength(1);

    store.invoke("updateArticleState", { id: 1, state: { isRead: true, isSaved: true } });

    expect(store.invoke("bootstrap", undefined).counts).toEqual({
      unread: 14,
      saved: 2,
      all: 17,
    });
    expect(store.invoke("articles", {}).articles.map((article) => article.id)).not.toContain(1);
    expect(
      store.invoke("articles", { state: "all", search: "solar-powered" }).articles,
    ).toHaveLength(1);
  });

  it("shows why the demo hid a post and removes the reason when the rule changes", () => {
    const store = new DemoStore(DEMO_NOW);
    const article = store.articles({ state: "all" }).articles.find((item) => item.id === 10);
    if (!article) throw new Error("Missing demo article");
    const feedId = article.feedId;
    if (!feedId) throw new Error("Missing feed");
    const rule = store.invoke("createRule", {
      name: "Keep research",
      feedId,
      conditions: [{ field: "title", pattern: "research" }],
      conditionOperator: "and",
      action: "keep",
    });
    const search = { feedId, search: "solar-powered" };
    expect(store.articles({ ...search, state: "all" }).articles).toEqual([]);
    for (const filter of [search, { search: search.search }]) {
      expect(store.articles({ ...filter, state: "hidden" }).articles).toEqual([
        { ...article, hiddenByRuleIds: [rule.id] },
      ]);
    }
    store.invoke("deleteRule", { id: rule.id });
    expect(store.articles({ ...search, state: "hidden" }).articles).toEqual([]);
    expect(store.articles({ ...search, state: "all" }).articles).toEqual([article]);
  });

  it("explains which actions are unavailable without changing the demo session", async () => {
    await expect(demoApi.importOpml(new File(["<opml/>"], "feeds.opml"))).rejects.toThrow(
      "OPML import is unavailable in the demo.",
    );
    await expect(demoApi.changePassword("demo-password")).rejects.toThrow(
      "Account management is unavailable in the demo.",
    );
    await expect(demoApi.passkeyAuthenticationOptions()).rejects.toThrow(
      "Account management is unavailable in the demo.",
    );
    await expect(demoApi.session()).resolves.toMatchObject({ id: "demo", hasPassword: false });
  });

  it("can reopen a searched article after marking the search results as read", () => {
    const store = new DemoStore(DEMO_NOW);
    const results = store.articles({ state: "unread", search: "solar-powered" });
    expect(results.articles.map((article) => article.id)).toEqual([10]);

    expect(store.markRead({ articleIds: results.articles.map((article) => article.id) })).toEqual({
      updated: 1,
    });
    expect(store.articles({ state: "unread", search: "solar-powered" }).articles).toEqual([]);
    expect(store.bootstrap().counts.unread).toBe(14);

    const reopened = store.articles({ state: "all", search: "solar-powered", anchorId: 10 });
    expect(reopened.articles).toMatchObject([{ id: 10, isRead: true }]);
    expect(reopened.anchorIndex).toBe(0);
  });

  it("continues from the last article after the previous page leaves Unread", () => {
    const store = new DemoStore(DEMO_NOW);
    const expected = store.articles({ state: "unread" }).articles.map(({ id }) => id);
    const seen: number[] = [];
    let page = store.articles({ state: "unread", limit: 2 });
    for (;;) {
      const articleIds = page.articles.map(({ id }) => id);
      seen.push(...articleIds);
      store.markRead({ articleIds });
      if (!page.nextCursor) break;
      page = store.articles({ cursor: page.nextCursor });
    }
    expect(seen).toEqual(expected);
    expect(store.bootstrap().counts.unread).toBe(0);
  });

  it("keeps feed settings counts in sync when changing article order", () => {
    const store = new DemoStore(DEMO_NOW);
    const query = { state: "unread", feedId: 2 } as const;
    const before = store.articles(query).articles;
    expect(store.feed(2)).toMatchObject({ totalCount: 2, unreadCount: 2 });
    const updated = store.updateFeed(2, { sortDirection: "oldest" });
    expect(updated).toMatchObject({ totalCount: 2, unreadCount: 2 });
    expect(store.articles(query).articles).toEqual(before.reverse());
    store.markRead({ articleIds: before.map((article) => article.id) });
    expect(store.feed(2)).toMatchObject({ totalCount: 2, unreadCount: 0 });
  });

  it("shows new saves first and preserves their order when read", () => {
    const store = new DemoStore(DEMO_NOW);
    store.updateArticleState(1, { isSaved: true });
    store.updateArticleState(2, { isSaved: true });
    store.updateArticleState(1, { isRead: true });
    expect(store.articles({ state: "saved" }).articles.map(({ id }) => id)).toEqual([
      2,
      1,
      DEMO_RELEASE_ARTICLE_ID,
    ]);
  });

  it("starts with an explorable folder hierarchy", () => {
    const store = new DemoStore(DEMO_NOW);
    const bootstrap = store.bootstrap();

    expect(bootstrap.folders).toMatchObject([
      { id: 5, parentId: null, name: "feedfold", unreadCount: 1 },
      { id: 1, parentId: null, unreadCount: 6 },
      { id: 2, parentId: 1, unreadCount: 3 },
      { id: 3, parentId: null, unreadCount: 3 },
      { id: 4, parentId: null, unreadCount: 3 },
    ]);
    expect(bootstrap.feeds.some((feed) => feed.folderId === null)).toBe(true);
    expect(store.articles({ state: "all", folderId: 1 }).articles).toHaveLength(6);
    expect(store.articles({ state: "all", folderId: 2 }).articles).toHaveLength(3);
  });

  it("keeps the linked feedfold release saved and first in the demo", () => {
    const store = new DemoStore(new Date("2027-08-12T12:00:00.000Z"));
    const release = store.article(DEMO_RELEASE_ARTICLE_ID);
    expect(release.isSaved).toBe(true);
    if (release.feedId === null) throw new Error("The release feed is missing");
    expect(release.url).toMatch(/^https:\/\/github\.com\/egornomic\/feedfold\/releases\/tag\/v/);
    expect(store.articles({ state: "all", feedId: release.feedId }).articles).toMatchObject([
      { id: release.id, isSaved: true, feedContentHtml: null, contentHtml: null },
    ]);

    for (const state of ["all", "unread", "saved"] as const) {
      expect(store.articles({ state }).articles[0]?.id).toBe(release.id);
      expect(store.articles({ state, groupBy: "feed" }).articles[0]?.id).toBe(release.id);
    }
  });

  it("moves a feed and its articles into a demo folder", () => {
    const store = new DemoStore(DEMO_NOW);
    const folder = store.invoke("createFolder", {
      name: "Design",
      parentId: null,
      sortDirection: "newest",
    });

    store.invoke("updateFeed", { id: 1, input: { folderId: folder.id } });

    const bootstrap = store.invoke("bootstrap", undefined);
    expect(bootstrap.folders.find((candidate) => candidate.id === folder.id)?.unreadCount).toBe(3);
    expect(store.invoke("articles", { state: "all", folderId: folder.id }).articles).toHaveLength(
      3,
    );
    expect(store.invoke("article", { id: 1 }).folderId).toBe(folder.id);
  });

  it("keeps saved demo content after unsubscribe and removes it on unsave", () => {
    const store = new DemoStore(DEMO_NOW);
    const article = store.article(DEMO_RELEASE_ARTICLE_ID);
    if (article.feedId === null) throw new Error("The release feed is missing");
    store.deleteFeed(article.feedId);
    expect(store.articles({ state: "saved" }).articles).toMatchObject([
      {
        id: article.id,
        feedId: null,
        folderId: null,
      },
    ]);
    expect(store.articles({ state: "all" }).articles.map(({ id }) => id)).not.toContain(article.id);
    expect(store.article(article.id)).toMatchObject({
      ...article,
      feedId: null,
      folderId: null,
    });
    expect(store.updateArticleState(article.id, { isSaved: false })).toMatchObject({
      isSaved: false,
    });
    expect(store.articles({ state: "saved" }).articles).toHaveLength(0);
    expect(() => store.article(article.id)).toThrow("no longer exists");
  });
});
