import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { api as demoApi } from "../../src/demo/api.js";
import { createDemoData, DEMO_RELEASE_ARTICLE_ID } from "../../src/demo/fixtures.js";
import { DemoStore } from "../../src/demo/store.js";

const DEMO_NOW = new Date("2026-08-12T12:00:00.000Z");

describe("static demo data", () => {
  it("reports a missing article as unavailable when a visitor follows a stale link", async () => {
    await expect(demoApi.article(999999999)).rejects.toMatchObject({ status: 404 });
  });

  it("finds visible text in both feed and full content without matching markup", () => {
    const data = createDemoData(DEMO_NOW);
    const selected = data.articles[0];
    if (!selected) throw new Error("Missing article");
    selected.feedContentHtml = "<p>inter<em>oper</em>able &amp; readable</p><p>next block</p>";
    selected.contentHtml = '<p title="attribute-secret">Extracted <em>body</em> &#169; 2026</p>';
    const store = new DemoStore(DEMO_NOW, data);
    const matches = (search: string) =>
      store.invoke("articles", { state: "all", search }).articles.map(({ id }) => id);
    expect(matches("interoperable & readable next block")).toEqual([selected.id]);
    expect(matches("Extracted body © 2026")).toEqual([selected.id]);
    expect(matches("attribute-secret")).toEqual([]);
    expect(matches("&#169;")).toEqual([]);
  });

  it("exports subscriptions as valid OPML with their exact titles and URLs", () => {
    const store = new DemoStore(DEMO_NOW);
    const title = 'News & "ideas" <today>';
    const feedUrl = "https://example.test/rss?a=1&b=2";
    store.invoke("updateFeed", { id: 1, input: { title, feedUrl } });
    const parent = store.invoke("createFolder", { name: "Journals" });
    const nested = store.invoke("createFolder", { name: "Science", parentId: parent.id });
    store.invoke("createFolder", { name: "Empty", parentId: parent.id });
    store.invoke("updateFeed", { id: 1, input: { folderId: nested.id } });
    const dom = new JSDOM(store.invoke("exportOpml", undefined), {
      contentType: "application/xml",
    });
    try {
      expect(dom.window.document.documentElement.tagName).toBe("opml");
      const journals = dom.window.document.querySelector("body > outline[title='Journals']");
      expect(
        journals?.querySelector("outline[title='Science'] > outline")?.getAttribute("xmlUrl"),
      ).toBe(feedUrl);
      expect(journals?.querySelector("outline[title='Empty']")).toBeTruthy();
      const exported = [...dom.window.document.querySelectorAll("outline[xmlUrl]")].map(
        (outline) => ({
          title: outline.getAttribute("title"),
          text: outline.getAttribute("text"),
          feedUrl: outline.getAttribute("xmlUrl"),
        }),
      );
      const feeds = store.invoke("bootstrap", undefined).feeds;
      expect(exported).toHaveLength(feeds.length);
      for (const feed of feeds) {
        expect(exported).toContainEqual({
          title: feed.title,
          text: feed.title,
          feedUrl: feed.feedUrl,
        });
      }
    } finally {
      dom.window.close();
    }
  });

  it("opens the demo with its unread articles and local account", async () => {
    const session = await demoApi.session();
    expect(session).toMatchObject({ hasPassword: false });
    const data = await demoApi.bootstrap();
    const unread = await demoApi.articles({ state: "unread" });
    expect(unread.articles.length).toBeGreaterThan(0);
    expect(unread.articles).toHaveLength(data.counts.unread);
    await expect(demoApi.authConfig()).resolves.toEqual({
      registrationAvailable: false,
      registrationMode: "closed",
      passkeysAvailable: false,
    });
    await expect(demoApi.passkeys()).resolves.toEqual({ passkeys: [], hasPassword: false });
  });

  it("shows the translation for the chosen text and keeps the original when no sample is available", () => {
    const data = createDemoData(DEMO_NOW);
    const id = DEMO_RELEASE_ARTICLE_ID;
    data.samples.set(id, {
      digest: "",
      french: "<p>Extrait</p>",
      fullFrench: "<p>Texte complet</p>",
    });
    const store = new DemoStore(DEMO_NOW, data);
    expect(store.invoke("translateArticle", { id, sourceKind: "feed" }).html).toBe(
      "<p>Extrait</p>",
    );
    expect(store.invoke("translateArticle", { id, sourceKind: "full" }).html).toBe(
      "<p>Texte complet</p>",
    );
    store.invoke("updateSettings", { translationLanguage: "Polish" });
    const fallback = store.invoke("translateArticle", { id, sourceKind: "full" });
    expect(fallback.html).toContain("French translations only");
    expect(fallback.html).toContain(store.invoke("article", { id: id }).contentHtml);
  });

  it("applies the new feed interval only to published subscriptions added after the change", () => {
    const store = new DemoStore(DEMO_NOW);
    const feedUrl = "https://weekly.example.test/releases";
    const [group] = store.invoke("analyzeWebPage", { url: feedUrl }).candidates;
    if (!group) throw new Error("Missing page selection");
    store.invoke("updateSettings", { pollIntervalMinutes: 360 });
    const page = store.invoke("createFeed", {
      sourceKind: "web",
      feedUrl,
      webConfig: group.config,
    });
    const published = store.invoke("createFeed", {
      sourceKind: "published",
      feedUrl: `${feedUrl}/feed.xml`,
    });
    store.invoke("updateSettings", { pollIntervalMinutes: 5 });
    expect(store.invoke("feed", { id: published.id }).pollIntervalMinutes).toBe(360);
    expect(store.invoke("feed", { id: page.id }).pollIntervalMinutes).toBe(180);
  });

  it("repairs a demo web feed with its own entries and keeps saved articles", () => {
    const data = createDemoData(DEMO_NOW);
    const feed = data.feeds.find((item) => item.sourceKind === "web");
    if (!feed) throw new Error("Missing sample web feed");
    const { id } = feed;
    const story = data.articles.find((article) => article.feedId === id);
    if (!story) throw new Error("Missing sample article");
    story.isSaved = true;
    feed.lastErrorKind = "selection_broken";
    feed.lastError = "Choose a new group";
    const store = new DemoStore(DEMO_NOW, data);
    const analysis = store.invoke("analyzeWebFeed", { id });
    const group = analysis.candidates[0];
    if (!group) throw new Error("Missing article group");
    expect(group.articles.map((article) => article.title)).toContain(story.title);
    expect(analysis.savedSelectionMatched).toBe(false);
    const updated = store.invoke("updateWebFeedSelection", {
      id,
      input: { config: group.config, savedSelectionId: analysis.savedSelectionId },
    });
    expect(updated).toMatchObject({
      lastErrorKind: null,
      lastError: null,
      webSelectionId: group.id,
    });
    expect(store.invoke("analyzeWebFeed", { id })).toMatchObject({
      savedSelectionMatched: true,
      selectedCandidateId: group.id,
    });
    expect(store.invoke("article", { id: story.id }).isSaved).toBe(true);
  });

  it("keeps a reader's X and YouTube choices after adding feeds and opening them again", () => {
    const store = new DemoStore(DEMO_NOW);
    const xPosts = { includeReplies: true, includeRetweets: false };
    const x = store.invoke("createFeed", {
      sourceKind: "published",
      feedUrl: "https://x.com/updates/rss",
      xPosts,
    });
    const youtube = store.invoke("createFeed", {
      sourceKind: "published",
      feedUrl: "https://www.youtube.com/feeds/videos.xml?channel_id=UCsXVk37bltHxD1rDPwtNM8Q",
      includeShorts: true,
    });
    const saved = store.invoke("bootstrap", undefined).feeds;
    expect(saved.find(({ id }) => id === x.id)?.xPosts).toEqual(xPosts);
    expect(saved.find(({ id }) => id === youtube.id)?.includeShorts).toBe(true);
    store.invoke("updateFeed", { id: x.id, input: { xPosts: { includeRetweets: true } } });
    expect(store.invoke("feed", { id: x.id }).xPosts).toEqual({
      includeReplies: true,
      includeRetweets: true,
    });
    store.invoke("updateFeed", { id: x.id, input: { feedUrl: "https://example.test/rss" } });
    expect(store.invoke("feed", { id: x.id }).xPosts).toBeUndefined();
  });

  it("removes a saved summary when the reader changes its prompt and keeps unrelated summaries", () => {
    const store = new DemoStore(DEMO_NOW);
    const [first, second] = store.invoke("articles", { state: "all" }).articles;
    const prompt = store.invoke("bootstrap", undefined).settings.customPrompts[0];
    if (!first || !second || !prompt) throw new Error("Missing sample");
    store.invoke("summarizeArticle", { id: first.id, promptId: null, regenerate: false });
    store.invoke("summarizeArticle", { id: second.id, promptId: prompt.id, regenerate: false });
    store.invoke("updateSettings", { summaryPrompt: "Summarize in a sentence." });
    expect(store.invoke("article", { id: first.id }).aiSummary).toBeNull();
    expect(store.invoke("article", { id: second.id }).aiSummary?.promptId).toBe(prompt.id);
    store.invoke("updateSettings", { customPromptChanges: [{ remove: prompt }] });
    expect(store.invoke("article", { id: second.id }).aiSummary).toBeNull();
  });

  it("records a refresh only for selected active subscriptions", () => {
    const store = new DemoStore(DEMO_NOW);
    store.invoke("updateFeed", { id: 2, input: { paused: true } });
    const before = new Map(
      store.invoke("bootstrap", undefined).feeds.map((feed) => [feed.id, feed.lastSuccessAt]),
    );
    expect(store.invoke("refresh", { feedIds: [1, 2] }).requested).toBe(1);
    const updated = store
      .invoke("bootstrap", undefined)
      .feeds.filter((feed) => feed.lastSuccessAt !== before.get(feed.id));
    expect(updated.map((feed) => feed.id)).toEqual([1]);
  });

  it("keeps reader filters and counts in sync with article actions", () => {
    const store = new DemoStore(DEMO_NOW);

    const before = store.invoke("bootstrap", undefined).counts;
    const article = store
      .invoke("articles", { state: "unread" })
      .articles.find((item) => !item.isSaved);
    if (!article) throw new Error("Missing unread article");
    store.invoke("updateArticleState", { id: article.id, state: { isRead: true, isSaved: true } });

    expect(store.invoke("bootstrap", undefined).counts).toEqual({
      unread: before.unread - 1,
      saved: before.saved + 1,
      all: before.all,
    });
    expect(store.invoke("articles", {}).articles.map((item) => item.id)).not.toContain(article.id);
    expect(store.invoke("articles", { state: "saved" }).articles).toContainEqual(
      expect.objectContaining({ id: article.id, isRead: true }),
    );
  });

  it("shows why the demo hid a post and removes the reason when the rule changes", () => {
    const store = new DemoStore(DEMO_NOW);
    const article = store
      .invoke("articles", { state: "all" })
      .articles.find((item) => item.id === 10);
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
    expect(store.invoke("articles", { ...search, state: "all" }).articles).toEqual([]);
    for (const filter of [search, { search: search.search }]) {
      expect(store.invoke("articles", { ...filter, state: "hidden" }).articles).toEqual([
        { ...article, hiddenByRuleIds: [rule.id] },
      ]);
    }
    store.invoke("deleteRule", { id: rule.id });
    expect(store.invoke("articles", { ...search, state: "hidden" }).articles).toEqual([]);
    expect(store.invoke("articles", { ...search, state: "all" }).articles).toEqual([article]);
  });

  it("does not report success when a visitor tries to delete a demo account", async () => {
    const before = await demoApi.bootstrap();
    const outcome = await demoApi.deleteAccount().then(
      () => "deleted",
      (error: Error) => error.message,
    );
    expect(outcome).toBe("Account management is unavailable in the demo.");
    expect((await demoApi.bootstrap()).feeds).toEqual(before.feeds);
  });

  it("explains which actions are unavailable without changing the demo session", async () => {
    await expect(demoApi.importOpml(new File(["<opml/>"], "feeds.opml"))).rejects.toThrow(
      "OPML import is unavailable in the demo.",
    );
    await expect(demoApi.changePassword("demo-password")).rejects.toThrow(
      "Account management is unavailable in the demo.",
    );
    await expect(demoApi.loginWithPasskey()).rejects.toThrow(
      "Account management is unavailable in the demo.",
    );
    await expect(demoApi.session()).resolves.toMatchObject({ id: "demo", hasPassword: false });
  });

  it("can reopen a searched article after marking the search results as read", () => {
    const store = new DemoStore(DEMO_NOW);
    const results = store.invoke("articles", { state: "unread", search: "solar-powered" });
    expect(results.articles.map((article) => article.id)).toEqual([10]);

    expect(
      store.invoke("markRead", { articleIds: results.articles.map((article) => article.id) }),
    ).toEqual({
      updated: 1,
    });
    expect(store.invoke("articles", { state: "unread", search: "solar-powered" }).articles).toEqual(
      [],
    );

    const reopened = store.invoke("articles", {
      state: "all",
      search: "solar-powered",
      anchorId: 10,
    });
    expect(reopened.articles).toMatchObject([{ id: 10, isRead: true }]);
    expect(reopened.anchorIndex).toBe(0);
  });

  it("continues from the last article after the previous page leaves Unread", () => {
    const store = new DemoStore(DEMO_NOW);
    const expected = store.invoke("articles", { state: "unread" }).articles.map(({ id }) => id);
    const seen: number[] = [];
    let page = store.invoke("articles", { state: "unread", limit: 2 });
    for (;;) {
      const articleIds = page.articles.map(({ id }) => id);
      seen.push(...articleIds);
      store.invoke("markRead", { articleIds });
      if (!page.nextCursor) break;
      page = store.invoke("articles", { cursor: page.nextCursor });
    }
    expect(seen).toEqual(expected);
    expect(store.invoke("bootstrap", undefined).counts.unread).toBe(0);
  });

  it("keeps feed settings counts in sync when changing article order", () => {
    const store = new DemoStore(DEMO_NOW);
    const query = { state: "unread", feedId: 2 } as const;
    const before = store.invoke("articles", query).articles;
    expect(store.invoke("feed", { id: 2 })).toMatchObject({ totalCount: 2, unreadCount: 2 });
    const updated = store.invoke("updateFeed", { id: 2, input: { sortDirection: "oldest" } });
    expect(updated).toMatchObject({ totalCount: 2, unreadCount: 2 });
    expect(store.invoke("articles", query).articles).toEqual(before.reverse());
    store.invoke("markRead", { articleIds: before.map((article) => article.id) });
    expect(store.invoke("feed", { id: 2 })).toMatchObject({ totalCount: 2, unreadCount: 0 });
  });

  it("shows new saves first and preserves their order when read", () => {
    const store = new DemoStore(DEMO_NOW);
    store.invoke("updateArticleState", { id: 1, state: { isSaved: true } });
    store.invoke("updateArticleState", { id: 2, state: { isSaved: true } });
    store.invoke("updateArticleState", { id: 1, state: { isRead: true } });
    expect(store.invoke("articles", { state: "saved" }).articles.map(({ id }) => id)).toEqual([
      2,
      1,
      DEMO_RELEASE_ARTICLE_ID,
    ]);
  });

  it("keeps the linked feedfold release saved and first in the demo", () => {
    const store = new DemoStore(new Date("2027-08-12T12:00:00.000Z"));
    const release = store.invoke("article", { id: DEMO_RELEASE_ARTICLE_ID });
    expect(release.isSaved).toBe(true);
    if (release.feedId === null) throw new Error("The release feed is missing");
    expect(release.url).toMatch(/^https:\/\/github\.com\/egornomic\/feedfold\/releases\/tag\/v/);

    for (const state of ["all", "unread", "saved"] as const) {
      expect(store.invoke("articles", { state }).articles[0]?.id).toBe(release.id);
      expect(store.invoke("articles", { state, groupBy: "feed" }).articles[0]?.id).toBe(release.id);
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
    const article = store.invoke("article", { id: DEMO_RELEASE_ARTICLE_ID });
    if (article.feedId === null) throw new Error("The release feed is missing");
    store.invoke("deleteFeed", { id: article.feedId });
    expect(store.invoke("articles", { state: "saved" }).articles).toMatchObject([
      {
        id: article.id,
        feedId: null,
        folderId: null,
      },
    ]);
    expect(store.invoke("articles", { state: "all" }).articles.map(({ id }) => id)).not.toContain(
      article.id,
    );
    expect(store.invoke("article", { id: article.id })).toMatchObject({
      ...article,
      feedId: null,
      folderId: null,
    });
    expect(
      store.invoke("updateArticleState", { id: article.id, state: { isSaved: false } }),
    ).toMatchObject({
      isSaved: false,
    });
    expect(store.invoke("articles", { state: "saved" }).articles).toHaveLength(0);
    expect(() => store.invoke("article", { id: article.id })).toThrow("no longer exists");
  });
});
