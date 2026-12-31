import { QueryClient } from "@tanstack/react-query";
import { assert, describe, expect, it } from "vitest";
import {
  articlePagesQuery,
  articleStates,
  invalidateArticleSummaries,
  readerKeys,
} from "../../src/client/api/query.js";
import { destinations, jumpResults } from "../../src/client/features/navigation/jump.js";
import {
  articleLabel,
  storyGroups,
  storyLabel,
} from "../../src/client/features/reader/article/article-format.js";
import { updateReaderArticleStates } from "../../src/client/features/reader/article-state.js";
import {
  articleSettingsInvalidation,
  filterRuleName,
  firstUnseenArticlePage,
  readerPageQuery,
  readerRouteForSelection,
  readerScopeLabel,
  readerScopeUnreadCount,
  reconcileArticles,
  refreshFeedIds,
  shouldAutoMarkRoutedArticleRead,
  updateBootstrapCounts,
} from "../../src/client/features/reader/reader-state.js";
import { AppDatabase } from "../../src/server/database.js";
import type { Article, BootstrapData, Feed, Folder } from "../../src/shared/types.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";

function folder(id: number, parentId: number | null, name: string): Folder {
  return {
    id,
    parentId,
    name,
    position: id,
    ordering: null,
    sortDirection: "newest",
    unreadCount: 1,
  };
}

function feed(id: number, folderId: number | null, title: string): Feed {
  return {
    id,
    folderId,
    title,
    feedUrl: `https://example.test/${id}.xml`,
    siteUrl: null,
    sourceKind: "published",
    lastErrorKind: null,
    deliveryError: null,
    sortDirection: null,
    lastMatchCount: null,
    createdAt: "2026-07-28T12:00:00.000Z",
    pollIntervalMinutes: 20,
    unreadCount: 1,
    totalCount: 1,
    paused: false,
    refreshing: false,
    lastPostAt: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastHttpStatus: null,
    lastError: null,
    nextPollAt: null,
  };
}

function bootstrap(): BootstrapData {
  return {
    folders: [folder(1, null, "Engineering"), folder(2, 1, "Frontend"), folder(3, null, "Cooking")],
    feeds: [
      feed(10, 1, "Platform"),
      feed(11, 2, "Interfaces"),
      feed(12, 3, "Recipes"),
      feed(13, null, "Loose notes"),
    ],
    settings: {
      pollIntervalMinutes: 20,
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
    counts: { unread: 1, saved: 0, all: 4 },
    capabilities: { manualRefresh: true },
  };
}

const article: Article = {
  contentRevision: 1,
  id: 100,
  feedId: 11,
  feedTitle: "Interfaces",
  feedSourceKind: "published",
  folderId: 2,
  title: "A useful article",
  url: "https://example.test/article",
  author: null,
  publishedAt: null,
  discoveredAt: "2026-07-28T12:00:00.000Z",
  summary: "",
  imageUrl: null,
  media: null,
  feedContentHtml: null,
  contentHtml: null,
  contentSource: null,
  extractionStatus: "feed",
  extractionError: null,
  aiSummary: null,
  isRead: false,
  isSaved: false,
};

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
    folders: [folder(1, null, "Design"), folder(2, 1, "Interfaces")],
    feeds: [
      feed(1, null, "Design Weekly"),
      feed(2, 2, "Daily Notes"),
      feed(3, null, "A Design Journal"),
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
  it("builds one canonical route and API query for each reader scope", () => {
    const route = readerRouteForSelection("saved", null, 2, "design systems");
    expect(route).toEqual({
      kind: "reader",
      scope: "folder",
      scopeId: 2,
      state: "saved",
      search: "design systems",
    });
    expect(readerPageQuery(route, "magazine", 7)).toEqual({
      state: "saved",
      folderId: 2,
      search: "design systems",
      limit: 100,
      anchorId: 7,
    });

    expect(readerRouteForSelection("unread", 10, 2, "").scope).toBe("feed");
    expect(readerRouteForSelection("all", null, null, "").scope).toBe("all");
  });

  it("targets explicit feeds, nested folder feeds, or every feed for refresh", () => {
    const data = bootstrap();
    expect(refreshFeedIds(data, 12, 1)).toEqual([12]);
    expect(refreshFeedIds(data, null, 1)).toEqual([10, 11]);
    expect(refreshFeedIds(data, null, null)).toBeUndefined();
    data.feeds.push({ ...feed(14, 2, "Paused"), paused: true });
    expect(refreshFeedIds(data, null, 1)).toEqual([10, 11]);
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

  it("adds newly delivered articles after the current reading sequence", () => {
    const current = [
      { ...article, id: 1, isRead: true },
      { ...article, id: 2, isRead: true, isSaved: true },
      { ...article, id: 3 },
    ];
    const delivered = { ...article, id: 4 };

    const { articles } = reconcileArticles(
      current,
      [
        {
          articles: [delivered, { ...article, id: 3 }, delivered],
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
    const updated = client.getQueryData<Article[]>(readerKeys.queue) ?? [];
    expect(
      updated.map(({ id, title, isRead, isSaved }) => ({
        id,
        title,
        isRead,
        isSaved,
      })),
    ).toEqual([
      { id: 1, title: "Full article", isRead: false, isSaved: true },
      { id: 2, title: article.title, isRead: false, isSaved: false },
    ]);
    expect(updated[0]?.contentHtml).toBe("<p>Extracted text</p>");
    client.clear();
  });

  it("continues through refreshed cursor pages until another unread article is reachable", async () => {
    const database = new AppDatabase(":memory:");
    const feed = database.feeds.createFeed(1, {
      title: "Busy feed",
      feedUrl: "https://example.test/busy.xml",
      folderId: null,
    });
    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: feed.title,
        siteUrl: null,
        articles: Array.from({ length: 8 }, (_, index) => {
          const articleNumber = index + 1;
          return {
            externalId: `article-${articleNumber}`,
            title: `Article ${articleNumber}`,
            url: null,
            author: null,
            publishedAt: new Date(Date.UTC(2026, 6, articleNumber)).toISOString(),
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          };
        }),
      },
    });

    try {
      const loaded = database.articles.listArticlePage(1, { state: "unread", limit: 6 }).articles;
      const freshHead = database.articles.listArticlePage(1, { state: "unread", limit: 2 });
      if (!freshHead.nextCursor) throw new Error("The live queue did not create a cursor");
      const loadedCursors: string[] = [];

      const page = await firstUnseenArticlePage(loaded, freshHead.nextCursor, async (cursor) => {
        if (!cursor) throw new Error("Missing continuation");
        loadedCursors.push(cursor);
        const next = database.articles.listArticlePage(1, {
          cursor,
        });
        return next;
      });

      expect(loadedCursors).toHaveLength(3);
      expect(page.articles.map(({ title }) => title)).toEqual(["Article 2", "Article 1"]);
      expect(page.nextCursor).toBeNull();
    } finally {
      database.close();
    }
  });

  it("keeps an open article unread after the reader explicitly marks it unread", () => {
    expect(shouldAutoMarkRoutedArticleRead(article, null)).toBe(true);
    expect(shouldAutoMarkRoutedArticleRead(article, article.id)).toBe(false);
    expect(shouldAutoMarkRoutedArticleRead({ ...article, isRead: true }, null)).toBe(false);
  });

  it("counts a read change in each visible subscription and only once in the parent folder", () => {
    const before = bootstrap();
    const shared = {
      ...article,
      isRead: true,
      memberships: [
        { feedId: 10, visible: true },
        { feedId: 11, visible: true },
        { feedId: 12, visible: false },
      ],
    };
    const updated = updateBootstrapCounts(before, [
      { article: shared, unreadDelta: 1, savedDelta: 1 },
    ]);
    expect(updated.counts).toEqual({ ...before.counts, unread: 2, saved: 1 });
    expect(updated.feeds.map((feed) => feed.unreadCount)).toEqual([2, 2, 1, 1]);
    expect(updated.folders.map((folder) => folder.unreadCount)).toEqual([2, 2, 1]);
  });

  it("updates only the affected counters and never makes a count negative", () => {
    const updated = updateBootstrapCounts(bootstrap(), [
      { article, unreadDelta: -2, savedDelta: 1 },
    ]);
    expect(updated.counts).toEqual({ unread: 0, saved: 1, all: 4 });
    expect(updated.feeds.map(({ id, unreadCount }) => [id, unreadCount])).toEqual([
      [10, 1],
      [11, 0],
      [12, 1],
      [13, 1],
    ]);
    expect(updated.folders.map(({ id, unreadCount }) => [id, unreadCount])).toEqual([
      [1, 0],
      [2, 0],
      [3, 1],
    ]);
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
      client.setQueryData(readerKeys.bootstrap, database.bootstrap.getBootstrap(1));
      client.setQueryData(readerKeys.queue, [first]);
      client.setQueryData(readerKeys.article(second.id), second);
      client.setQueryData(articlePagesQuery({ state: "all" }).queryKey, {
        pages: [page],
        pageParams: [null],
      });

      const flags = articleStates(client);
      flags.change(page.articles);
      const undo = updateReaderArticleStates(client, page.articles, { isRead: true });
      const pending = client.getQueryData<BootstrapData>(readerKeys.bootstrap);
      expect(pending?.counts.unread).toBe(0);
      expect(pending?.folders.map((folder) => folder.unreadCount)).toEqual([0, 0]);
      updateReaderArticleStates(client, [second], { isSaved: true });
      database.articles.updateArticleState(1, second.id, { isSaved: true });
      undo();

      expect(client.getQueryData(readerKeys.bootstrap)).toEqual(database.bootstrap.getBootstrap(1));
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

  it("keeps ancestor unread counts consistent with stored read and unread changes", () => {
    const database = new AppDatabase(":memory:");
    try {
      const root = database.folders.createFolder(1, { name: "Engineering" });
      const parent = database.folders.createFolder(1, { name: "Frontend", parentId: root.id });
      const child = database.folders.createFolder(1, { name: "React", parentId: parent.id });
      database.folders.createFolder(1, { name: "Backend", parentId: root.id });
      const feed = database.feeds.createFeed(1, {
        title: "React updates",
        feedUrl: "https://example.test/react.xml",
        folderId: child.id,
      });
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: feed.title,
          siteUrl: null,
          articles: [{ ...article, externalId: "nested-story" }],
        },
      });

      for (const isRead of [true, false]) {
        const initial = database.articles.listArticlePage(1, { state: "all" }).articles[0];
        assert.isDefined(initial);
        database.articles.updateArticleState(1, initial.id, { isRead: !isRead });
        const stored = database.articles.listArticlePage(1, { state: "all" }).articles[0];
        assert.isDefined(stored);
        const before = {
          ...database.bootstrap.getBootstrap(1),
          aiSettings: bootstrap().aiSettings,
        };
        const client = new QueryClient();
        const pagesKey = articlePagesQuery({ state: "all" }).queryKey;
        client.setQueryData(readerKeys.bootstrap, before);
        client.setQueryData(readerKeys.queue, [stored]);
        client.setQueryData(readerKeys.article(stored.id), stored);
        client.setQueryData(pagesKey, {
          pages: [database.articles.listArticlePage(1, { state: "all" })],
          pageParams: [null],
        });
        const flags = articleStates(client);
        flags.change([stored]);
        const rollback = updateReaderArticleStates(client, [stored], { isRead });
        // Duplicate deliveries must not change counts a second time.
        updateReaderArticleStates(client, [stored], { isRead });
        const optimistic = client.getQueryData<BootstrapData>(readerKeys.bootstrap);
        assert.isDefined(optimistic);
        database.articles.updateArticleState(1, stored.id, { isRead });
        const persisted = database.bootstrap.getBootstrap(1);
        expect(optimistic.folders).toEqual(persisted.folders);
        expect(optimistic.feeds).toEqual(persisted.feeds);
        expect(optimistic.counts).toEqual(persisted.counts);
        expect(client.getQueryData<Article[]>(readerKeys.queue)?.[0]?.isRead).toBe(isRead);
        const detail = client.getQueryData<Article>(readerKeys.article(stored.id));
        const row = client.getQueryData<{ pages: { articles: Article[] }[] }>(pagesKey)?.pages[0]
          ?.articles[0];
        assert.isDefined(detail);
        assert.isDefined(row);
        expect(flags.current(detail).isRead).toBe(isRead);
        expect(flags.current(row).isRead).toBe(isRead);
        // Undo the same transition locally and through the real database.
        rollback();
        database.articles.updateArticleState(1, stored.id, { isRead: stored.isRead });
        const restored = client.getQueryData<BootstrapData>(readerKeys.bootstrap);
        expect(restored?.counts).toEqual(database.bootstrap.getBootstrap(1).counts);
        expect(restored?.folders).toEqual(database.bootstrap.getBootstrap(1).folders);
        client.clear();
      }
    } finally {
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
    expect([...invalidation.invalidatedSummaryPromptIds]).toEqual([null, "changed"]);

    const articles = [
      summarizedArticle(1, null),
      summarizedArticle(2, "changed"),
      summarizedArticle(3, "kept"),
    ];
    const client = new QueryClient();
    for (const story of articles) client.setQueryData(readerKeys.article(story.id), story);
    const unchanged = articleSettingsInvalidation(previous, previous);
    expect(unchanged.resetTranslationState).toBe(false);
    invalidateArticleSummaries(client, unchanged.invalidatedSummaryPromptIds);
    for (const story of articles) {
      expect(client.getQueryData(readerKeys.article(story.id))).toBe(story);
    }

    invalidateArticleSummaries(client, invalidation.invalidatedSummaryPromptIds);
    const expected = articles.map((story) =>
      story.id === 3 ? story : { ...story, aiSummary: null },
    );
    for (const story of expected) {
      expect(client.getQueryData(readerKeys.article(story.id))).toEqual(story);
    }
    client.clear();
  });

  it("derives stable labels for reader scopes and generated filter rules", () => {
    const data = bootstrap();
    expect(readerScopeLabel(data, 11, null, "unread")).toBe("Interfaces");
    expect(readerScopeLabel(data, null, 1, "saved")).toBe("Engineering");
    expect(readerScopeLabel(data, null, null, "unread")).toBe("Feed");
    expect(readerScopeLabel(data, null, null, "all")).toBe("Feed");
    expect(readerScopeLabel(data, null, null, "read")).toBe("Read");
    expect(readerScopeLabel(data, null, null, "saved")).toBe("Saved");
    expect(readerScopeLabel(data, 999, null, "all")).toBe("Feed");
    expect(filterRuleName("x".repeat(100))).toBe(`Filter: ${"x".repeat(71)}…`);
  });

  it("reports unread counts for the active reader scope", () => {
    const data = bootstrap();
    data.counts.unread = 9;
    assert.isDefined(data.feeds[1]);
    assert.isDefined(data.folders[0]);
    data.feeds[1] = { ...data.feeds[1], unreadCount: 4 };
    data.folders[0] = { ...data.folders[0], unreadCount: 7 };

    expect(readerScopeUnreadCount(data, null, null)).toBe(9);
    expect(readerScopeUnreadCount(data, 11, null)).toBe(4);
    expect(readerScopeUnreadCount(data, null, 1)).toBe(7);
  });
});
