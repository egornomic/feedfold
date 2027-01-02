import { QueryClient } from "@tanstack/react-query";
import { assert, describe, expect, it } from "vitest";
import { destinations, jumpResults } from "../../src/client/features/navigation/jump.js";
import { articleSettingsInvalidation } from "../../src/client/features/reader/article/article-ai-state.js";
import {
  articleLabel,
  storyGroups,
  storyLabel,
} from "../../src/client/features/reader/article/article-format.js";
import {
  firstUnseenArticlePage,
  readerHeading,
  readerPageQuery,
  reconcileArticles,
} from "../../src/client/features/reader/reader-state.js";
import { filterRuleName } from "../../src/client/features/rules/rule-draft.js";
import {
  updateBootstrapCounts,
  updateReaderArticleStates,
} from "../../src/client/library/article-state.js";
import { articleStates, readerKeys } from "../../src/client/library/cache.js";
import { invalidateArticleSummaries } from "../../src/client/library/invalidation.js";
import { refreshFeedIds } from "../../src/client/library/refresh.js";
import { AppDatabase } from "../../src/server/database.js";
import { ALL_FEEDS, feedScope, readerRoute } from "../../src/shared/app-routes.js";
import type { Article, BootstrapData } from "../../src/shared/types.js";
import { feed, folder, readerArticle, seedReaderBacklog } from "../helpers/reader-backlog.js";

function bootstrap(): BootstrapData {
  return {
    folders: [folder(1, "Engineering"), folder(2, "Frontend", 1), folder(3, "Cooking")],
    feeds: [
      feed(10, { folderId: 1, title: "Platform" }),
      feed(11, { folderId: 2, title: "Interfaces" }),
      feed(12, { folderId: 3, title: "Recipes" }),
      feed(13, { title: "Loose notes" }),
    ],
    settings: {
      pollIntervalMinutes: 30,
      ordering: "chronological",
      sortDirection: "newest",
      groupRelatedArticles: true,
      duplicateArticleWindowDays: 7,
      singleKeyShortcuts: true,
      markReadOnScroll: true,
      showYouTubeDescriptions: false,
      translationLanguage: "English",
      summaryPrompt: "Summarize",
      translationPrompt: "Translate",
      customPrompts: [],
    },
    aiSettings: {
      credentialStorageAvailable: false,
      providers: [],
      features: { articleSummary: null },
    },
    counts: { unread: 3, saved: 0, all: 4 },
    capabilities: { manualRefresh: true },
  };
}

const article = readerArticle();

function summarizedArticle(id: number, promptId: string | null): Article {
  return {
    ...article,
    id,
    aiSummary: {
      text: "Summary",
      promptId,
      provider: "openai",
      model: "example-model",
      sourceKind: "feed",
      generatedAt: "2026-07-28T12:00:00.000Z",
      usage: { inputTokens: null, outputTokens: null },
      grounding: null,
    },
  };
}

describe("jump to a feed or folder", () => {
  const items = destinations({
    folders: [folder(1, "Design"), folder(2, "Interfaces", 1)],
    feeds: [
      feed(1, { title: "Design Weekly" }),
      feed(2, { folderId: 2, title: "Daily Notes" }),
      feed(3, { title: "A Design Journal" }),
    ],
  });

  it("ranks exact and prefix names before matches in the middle or parent folder", () => {
    const results = jumpResults(items, ["feed:2"], " DESIGN ");
    expect(results[0]?.items.map((item) => item.name)).toEqual([
      "Design",
      "Design Weekly",
      "A Design Journal",
      "Daily Notes",
      "Interfaces",
    ]);
    expect(jumpResults(items, [], "notes design")[0]?.items).toMatchObject([
      { name: "Daily Notes", path: "Design / Interfaces" },
    ]);
    expect(jumpResults(items, [], "notes other")).toEqual([]);
  });

  it("keeps recent feeds and folders distinct and omits deleted subscriptions", () => {
    const results = jumpResults(items, ["feed:1", "folder:1", "feed:90"], "");
    expect(results[0]?.items.map((item) => item.name)).toEqual(["Design Weekly", "Design"]);
    expect(results.flatMap((group) => group.items)).toHaveLength(items.length);
  });
});

describe("reader state", () => {
  it("keeps the active search, folder and selected story when loading saved articles", () => {
    const route = readerRoute({ scope: "folder", scopeId: 2 }, "saved", "design systems");
    expect(readerPageQuery(route, "magazine", 7)).toMatchObject({
      state: "saved",
      folderId: 2,
      search: "design systems",
      anchorId: 7,
    });
    const nested = readerRoute(feedScope(10), "unread", "");
    expect(readerPageQuery(nested, "magazine")).toMatchObject({ state: "unread", feedId: 10 });
  });

  it("targets explicit feeds, nested folder feeds, or every feed for refresh", () => {
    const data = bootstrap();
    expect(refreshFeedIds(data, feedScope(12))).toEqual([12]);
    expect(refreshFeedIds(data, ALL_FEEDS)).toBeUndefined();
    data.feeds.push(feed(14, { folderId: 2, paused: true }));
    expect(refreshFeedIds(data, { scope: "folder", scopeId: 1 })).toEqual([10, 11]);
  });

  it("keeps the source article at its prior position when a rule hides it", () => {
    const source = { ...article, id: 2 };
    const { articles } = reconcileArticles(
      [],
      [
        {
          articles: [
            { ...article, id: 1 },
            { ...article, id: 3 },
          ],
          nextCursor: null,
          anchorIndex: null,
        },
      ],
      { state: "all" },
      "replace",
      { article: source, index: 1 },
      (row) => row,
    );
    expect(articles.map((row) => row.id)).toEqual([1, 2, 3]);
  });

  it("keeps newer article content and refreshed read and saved flags on return from a rule", () => {
    const client = new QueryClient();
    const flags = articleStates(client);
    const source = { ...article, contentRevision: 2, contentHtml: "<p>Full source article</p>" };
    const refreshed = { ...article, contentRevision: 1, isRead: true, isSaved: true };
    flags.change([refreshed]);
    const { articles } = reconcileArticles(
      [],
      [{ articles: [refreshed], nextCursor: null, anchorIndex: null }],
      { state: "all" },
      "replace",
      { article: source, index: 0 },
      flags.current,
    );
    expect(articles[0]).toMatchObject({
      id: source.id,
      contentHtml: source.contentHtml,
      isRead: true,
      isSaved: true,
    });
    client.clear();
  });

  it("drops removed stories, keeps local reads and appends each new arrival once", () => {
    const current = [
      { ...article, id: 1, isRead: true },
      { ...article, id: 2, isRead: true, isSaved: true },
      { ...article, id: 3 },
    ];
    const delivered = { ...article, id: 4 };

    const { articles } = reconcileArticles(
      [...current, { ...article, id: 5 }],
      [
        {
          articles: [delivered],
          nextCursor: "older",
          anchorIndex: null,
        },
        {
          articles: [delivered, { ...article, id: 3 }],
          nextCursor: null,
          anchorIndex: null,
        },
      ],
      { state: "unread" },
      "refresh",
      null,
      (row) => row,
    );

    expect(articles).toEqual([...current, delivered]);
  });

  it("shows the writer and full post count for X groups including image posts", () => {
    const first = {
      ...article,
      id: 1,
      storyId: 1,
      title: "",
      summary: "Here are the results",
      author: "@writer",
      url: "https://x.com/writer/status/1",
    };
    const image = {
      ...first,
      id: 2,
      summary: "",
      imageUrl: "https://pbs.twimg.com/media/chart.jpg",
      url: "https://x.com/writer/status/2",
    };
    const rows = [first, image];
    expect(rows.map(articleLabel)).toEqual(["Here are the results", "Image post"]);
    expect(storyGroups([first]).size).toBe(0);
    const group = storyGroups(rows).get(image.id);
    assert(group);
    expect(group.source).toBe("@writer");
    expect(storyLabel(group)).toBe("2 posts");
    expect(group.articles).toEqual(rows);
  });

  it("keeps a partially read group together when the unread list gets a new lead", () => {
    const first = { ...article, id: 1, storyId: 1, isRead: true };
    const second = { ...article, id: 2, storyId: 1 };
    const last = { ...article, id: 3, storyId: 1 };
    const corrected = { ...second, storyId: 2, title: "Corrected headline", contentRevision: 2 };
    const { articles } = reconcileArticles(
      [first, second, last],
      [{ articles: [corrected, { ...last, storyId: 2 }], nextCursor: null, anchorIndex: null }],
      { state: "unread" },
      "refresh",
      null,
      (row) => row,
    );
    expect(articles.map((row) => row.storyId)).toEqual([1, 1, 1]);
    const group = storyGroups(articles).get(second.id);
    expect(group?.articles).toMatchObject([
      { id: 1, isRead: true },
      { id: 2, title: "Corrected headline", isRead: false },
      { id: 3, isRead: false },
    ]);
  });

  it("updates stored read and saved state without replacing the active queue's content or order", () => {
    const current = [
      {
        ...article,
        id: 1,
        title: "Full article",
        contentHtml: "<p>Extracted text</p>",
        isRead: true,
      },
      { ...article, id: 2, isSaved: true },
    ];
    const refreshed = [
      { ...article, id: 2, title: "Refreshed two" },
      { ...article, id: 1, title: "Refreshed one", isSaved: true },
      { ...article, id: 3, title: "Delivered three" },
    ];

    const client = new QueryClient();
    client.setQueryData(readerKeys.queue, current);
    articleStates(client).change(refreshed);
    expect(client.getQueryData(readerKeys.queue)).toMatchObject([
      {
        id: 1,
        title: "Full article",
        contentHtml: "<p>Extracted text</p>",
        isRead: false,
        isSaved: true,
      },
      { id: 2, title: article.title, isRead: false, isSaved: false },
    ]);
    client.clear();
  });

  it("continues through refreshed cursor pages until another unread article is reachable", async () => {
    const database = new AppDatabase(":memory:");
    try {
      seedReaderBacklog(database, "Busy feed", 8);
      const loaded = database.articles.listArticlePage(1, { state: "unread", limit: 6 }).articles;
      const freshHead = database.articles.listArticlePage(1, { state: "unread", limit: 2 });
      if (!freshHead.nextCursor) throw new Error("The live queue did not create a cursor");
      const page = await firstUnseenArticlePage(loaded, freshHead.nextCursor, async (cursor) => {
        if (!cursor) throw new Error("Missing continuation");
        return database.articles.listArticlePage(1, { cursor });
      });
      expect(page.articles.map(({ title }) => title)).toEqual(["Busy feed 0006", "Busy feed 0007"]);
      expect(page.nextCursor).toBeNull();
    } finally {
      database.close();
    }
  });

  it("counts a read change in each visible subscription and only once in the parent folder", () => {
    const before = bootstrap();
    const shared = {
      ...article,
      memberships: [
        { feedId: 10, visible: true },
        { feedId: 11, visible: true },
        { feedId: 12, visible: false },
      ],
    };
    const updated = updateBootstrapCounts(before, [
      { article: shared, unreadDelta: -1, savedDelta: 1 },
    ]);
    expect(updated.counts).toEqual({ ...before.counts, unread: 2, saved: 1 });
    expect(updated.feeds.map((feed) => feed.unreadCount)).toEqual([0, 0, 1, 1]);
    expect(updated.folders.map((folder) => folder.unreadCount)).toEqual([0, 0, 1]);
  });

  it("restores unread counts after a failed batch without undoing a later save", () => {
    const database = new AppDatabase(":memory:");
    const client = new QueryClient();
    try {
      const { feed } = seedReaderBacklog(database, "Updates", 4);
      const parent = database.folders.createFolder(1, { name: "News" });
      const child = database.folders.createFolder(1, { name: "Local", parentId: parent.id });
      database.feeds.updateFeed(1, feed.id, { folderId: child.id });
      const page = database.articles.listArticlePage(1, { state: "all" });
      const [first, second] = page.articles;
      assert.isDefined(first);
      assert.isDefined(second);
      client.setQueryData(readerKeys.bootstrap, database.getBootstrap(1));
      client.setQueryData(readerKeys.queue, [first]);
      client.setQueryData(readerKeys.article(second.id), second);

      const flags = articleStates(client);
      flags.change(page.articles);
      const undo = updateReaderArticleStates(client, page.articles, { isRead: true });
      const pending = client.getQueryData<BootstrapData>(readerKeys.bootstrap);
      expect(pending?.counts.unread).toBe(0);
      expect(pending?.folders.map((folder) => folder.unreadCount)).toEqual([0, 0]);
      updateReaderArticleStates(client, [second], { isSaved: true });
      database.articles.updateArticleState(1, second.id, { isSaved: true });
      undo();

      expect(client.getQueryData(readerKeys.bootstrap)).toEqual(database.getBootstrap(1));
      expect(client.getQueryData(readerKeys.queue)).toMatchObject([
        { id: first.id, isRead: false },
      ]);
      const detail = client.getQueryData<Article>(readerKeys.article(second.id));
      assert.isDefined(detail);
      expect(flags.current(detail)).toMatchObject({
        isRead: false,
        isSaved: true,
      });
    } finally {
      client.clear();
      database.close();
    }
  });

  it("counts repeated read and unread changes once across all ancestor folders", () => {
    const database = new AppDatabase(":memory:");
    const client = new QueryClient();
    try {
      const root = database.folders.createFolder(1, { name: "Engineering" });
      const parent = database.folders.createFolder(1, { name: "Frontend", parentId: root.id });
      const child = database.folders.createFolder(1, { name: "React", parentId: parent.id });
      database.folders.createFolder(1, { name: "Backend", parentId: root.id });
      const { feed } = seedReaderBacklog(database, "React updates", 2);
      database.feeds.updateFeed(1, feed.id, { folderId: child.id });
      const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
      assert.isDefined(story);
      client.setQueryData(readerKeys.bootstrap, database.getBootstrap(1));
      for (const isRead of [true, false]) {
        updateReaderArticleStates(client, [story], { isRead });
        updateReaderArticleStates(client, [story], { isRead });
        database.articles.updateArticleState(1, story.id, { isRead });
        const preview = client.getQueryData<BootstrapData>(readerKeys.bootstrap);
        const persisted = database.getBootstrap(1);
        expect(preview?.counts).toEqual(persisted.counts);
        expect(preview?.folders).toEqual(persisted.folders);
        expect(preview?.feeds).toEqual(persisted.feeds);
      }
    } finally {
      client.clear();
      database.close();
    }
  });

  it("invalidates only AI output affected by changed reader settings", () => {
    const previous = {
      ...bootstrap().settings,
      customPrompts: [
        { id: "changed", name: "Changed", prompt: "Old instructions" },
        { id: "kept", name: "Kept", prompt: "Stable instructions" },
      ],
    };
    const next = {
      ...previous,
      summaryPrompt: "A new default summary prompt",
      translationLanguage: "Polish",
      customPrompts: [
        { id: "changed", name: "Changed", prompt: "New instructions" },
        { id: "kept", name: "Renamed only", prompt: "Stable instructions" },
      ],
    };

    const invalidation = articleSettingsInvalidation(previous, next);
    expect(invalidation.resetTranslationState).toBe(true);
    const client = new QueryClient();
    client.setQueryData(readerKeys.article(1), summarizedArticle(1, null));
    client.setQueryData(readerKeys.article(2), summarizedArticle(2, "changed"));
    client.setQueryData(readerKeys.article(3), summarizedArticle(3, "kept"));
    invalidateArticleSummaries(client, invalidation.invalidatedSummaryPromptIds);
    const summary = (id: number) => client.getQueryData<Article>(readerKeys.article(id))?.aiSummary;
    expect(summary(1)).toBeNull();
    expect(summary(2)).toBeNull();
    expect(summary(3)?.text).toBe("Summary");
    client.clear();
  });

  it("shortens a long rule name without leaving a space before the ellipsis", () => {
    const start = "A".repeat(70);
    expect(filterRuleName(`${start} and more`)).toBe(`Filter: ${start}…`);
  });

  it("reports the name and unread count of the active reader scope", () => {
    const data = bootstrap();
    data.counts.unread = 9;
    assert.isDefined(data.feeds[1]);
    assert.isDefined(data.folders[0]);
    data.feeds[1] = { ...data.feeds[1], unreadCount: 4 };
    data.folders[0] = { ...data.folders[0], unreadCount: 7 };

    expect(readerHeading(data, readerRoute(ALL_FEEDS, "unread", ""))).toEqual({
      title: "Feed",
      unreadCount: 9,
    });
    expect(readerHeading(data, readerRoute(feedScope(11), "unread", ""))).toEqual({
      title: "Interfaces",
      unreadCount: 4,
    });
    expect(readerHeading(data, readerRoute({ scope: "folder", scopeId: 1 }, "saved", ""))).toEqual({
      title: "Engineering",
      unreadCount: 7,
    });
  });
});
