import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { completeFeedRefresh } from "../helpers/feeds.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function publishSharedArticle(
  database: AppDatabase,
  feedId: number,
  title = "Shared article",
): void {
  completeFeedRefresh(database.feeds, feedId, {
    httpStatus: 200,
    etag: null,
    parsed: {
      title: "Shared feed",
      siteUrl: null,
      articles: [
        {
          externalId: "shared",
          title,
          url: "https://publisher.example.test/shared",
          author: null,
          publishedAt: null,
          summary: "",
          imageUrl: null,
          feedContentHtml: null,
        },
      ],
    },
  });
}

function manuallyUnreadSharedArticle(
  database: AppDatabase,
  userId: number,
  feedId: number,
): number {
  const sharedArticle = database.articles.listArticlePage(userId, { state: "all" }).articles[0];
  if (!sharedArticle) throw new Error("Shared article was not delivered");
  database.rules.createRule(userId, {
    name: "Mark shared articles read",
    feedId,
    conditions: [{ field: "title", pattern: "shared article" }],
    conditionOperator: "and",
    action: "mark_read",
  });
  database.articles.updateArticleState(userId, sharedArticle.id, { isRead: false });
  return sharedArticle.id;
}

describe("shared feed sources", () => {
  it("allows 14 days of late posts per subscription and keeps every update after a long outage", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
    const first = await auth.register("first-reader", "reader-password");
    const second = await auth.register("later-reader", "reader-password");
    if (!first || !second) throw new Error("Missing readers");
    const feedUrl = "https://t.me/Example_Channel";
    const feed = database.feeds.createFeed(first.user.id, { feedUrl });
    const post = (externalId: string, publishedAt: string | null) => ({
      externalId,
      publishedAt,
      title: "",
      url: `${feedUrl}/${externalId}`,
      author: null,
      summary: externalId,
      imageUrl: null,
      feedContentHtml: null,
    });
    const publish = (...articles: ReturnType<typeof post>[]) =>
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: { title: "Channel", siteUrl: feedUrl, articles },
      });
    const received = (userId: number) =>
      database.articles.listArticlePage(userId, { state: "all" }).articles.map((a) => a.summary);
    publish(post("initial", "2020-06-01T00:00:00.000Z"));
    vi.setSystemTime(new Date("2026-10-01T12:00:00Z"));
    database.feeds.createFeed(second.user.id, { feedUrl });

    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    publish(
      post("archive", "2016-01-01T00:00:00.000Z"),
      post("too-early", "2026-08-18T11:59:59.999Z"),
      post("boundary", "2026-08-18T12:00:00.000Z"),
      post("between", "2026-09-02T00:00:00.000Z"),
      post("both", "2026-10-02T00:00:00.000Z"),
      post("undated", null),
    );
    completeFeedRefresh(database.feeds, feed.id, { httpStatus: 304, etag: null });
    expect(received(first.user.id)).toEqual(["undated", "both", "between", "boundary", "initial"]);
    expect(received(second.user.id)).toEqual(["undated", "both", "initial"]);
  });

  it("keeps personal website links out of other subscriptions and their OPML exports", async () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    await auth.register("first-reader", "reader-password");
    const other = await auth.register("second-reader", "reader-password");
    if (!other) throw new Error("Missing second account");
    const feedUrl = "https://example.test/feed";
    const first = database.feeds.createFeed(1, { feedUrl, siteUrl: "https://one.test/" });
    const second = database.feeds.createFeed(other.user.id, {
      feedUrl,
      siteUrl: "https://two.test/",
    });
    expect(second.siteUrl).toBe("https://two.test/");
    database.feeds.updateFeed(other.user.id, second.id, { siteUrl: "https://new.test/" });
    expect(database.feeds.getFeed(1, first.id)?.siteUrl).toBe("https://one.test/");
    expect(database.opml.export(1)).toContain("https://one.test/");
    expect(database.opml.export(other.user.id)).toContain("https://new.test/");
  });

  it("discards a late summary after a different reader replaces a deleted account", async () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const auth = new AuthService(database.auth, 20, { maxAccounts: 5 });
    const subscribe = async (username: string) => {
      const session = await auth.register(username, "reader-password");
      if (!session) throw new Error("Missing reader");
      const userId = session.user.id;
      const feed = database.feeds.createFeed(userId, { feedUrl: "https://example.test/news" });
      return { userId, feed };
    };
    const owner = await subscribe("owner");
    const previous = await subscribe("previous");
    publishSharedArticle(database, owner.feed.id);
    const [article] = database.articles.listArticlePage(previous.userId, { state: "all" }).articles;
    if (!article) throw new Error("Missing shared article");
    const source = database.ai.getArticleForAi(previous.userId, article.id);
    if (!source) throw new Error("Missing summary source");
    expect(auth.deleteAccount(previous.userId)).toBe(true);
    const current = await subscribe("current");
    expect(database.articles.getArticle(current.userId, article.id)).not.toBeNull();
    const result = database.ai.saveArticleAiSummary(previous.userId, article.id, source.revision, {
      promptVersion: 1,
      promptId: null,
      sourceKind: "excerpt",
      provider: "openai",
      model: "test-model",
      text: "Previous reader's summary",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    expect(result).toBeNull();
    expect(database.articles.getArticle(current.userId, article.id)?.aiSummary).toBeNull();
  });

  it("fetches and stores a public feed once while keeping delivery state account-specific", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const firstUser = (await auth.register("first-reader", "reader-password"))?.user;
    const secondUser = (await auth.register("second-reader", "reader-password"))?.user;
    if (!firstUser || !secondUser) throw new Error("Test accounts were not created");

    const feedUrl = "https://publisher.example.test/feed.xml";
    const firstFeed = database.feeds.createFeed(firstUser.id, { feedUrl });
    const secondFeed = database.feeds.createFeed(secondUser.id, { feedUrl });
    let requests = 0;
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        1_000,
        undefined,
        async () => {
          requests += 1;
          return new Response(
            `<?xml version="1.0"?><rss version="2.0"><channel>
           <title>Shared publisher</title><link>https://publisher.example.test/</link>
           <item><guid>one</guid><title>One article</title>
             <link>https://publisher.example.test/one</link></item>
         </channel></rss>`,
            { status: 200, headers: { "content-type": "application/rss+xml" } },
          );
        },
      ),
      2,
    );
    cleanups.push(
      () => database.close(),
      () => refresh.stop(),
    );

    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(1);
    expect(refresh.request([firstFeed.id, secondFeed.id])).toEqual({
      requested: 1,
      refreshingFeedIds: [firstFeed.id, secondFeed.id],
    });
    expect(refresh.request([secondFeed.id])).toEqual({ requested: 0, refreshingFeedIds: [] });
    await refresh.waitForIdle();

    expect(requests).toBe(1);
    expect(database.connection.prepare("SELECT COUNT(*) FROM articles").pluck().get()).toBe(1);
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_articles").pluck().get()).toBe(2);

    const firstArticle = database.articles.listArticlePage(firstUser.id, { state: "all" })
      .articles[0];
    const secondArticle = database.articles.listArticlePage(secondUser.id, { state: "all" })
      .articles[0];
    expect(firstArticle).toMatchObject({ id: secondArticle?.id, isRead: false, isSaved: false });

    if (!firstArticle) throw new Error("Shared article was not delivered");
    database.articles.updateArticleState(firstUser.id, firstArticle.id, {
      isRead: true,
      isSaved: true,
    });
    expect(database.articles.getArticle(firstUser.id, firstArticle.id)).toMatchObject({
      isRead: true,
      isSaved: true,
    });
    expect(database.articles.getArticle(secondUser.id, firstArticle.id)).toMatchObject({
      isRead: false,
      isSaved: false,
    });

    const firstAiArticle = database.ai.getArticleForAi(firstUser.id, firstArticle.id);
    const secondAiArticle = database.ai.getArticleForAi(secondUser.id, firstArticle.id);
    if (!firstAiArticle || !secondAiArticle) throw new Error("Shared AI source was unavailable");
    database.ai.saveArticleAiSummary(firstUser.id, firstArticle.id, firstAiArticle.revision, {
      promptVersion: 1,
      promptId: null,
      sourceKind: "excerpt",
      provider: "openai",
      model: "test-model",
      text: "First account summary",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    database.ai.saveArticleAiSummary(secondUser.id, firstArticle.id, secondAiArticle.revision, {
      promptVersion: 1,
      promptId: null,
      sourceKind: "excerpt",
      provider: "openai",
      model: "test-model",
      text: "Second account summary",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    expect(database.articles.getArticle(firstUser.id, firstArticle.id)?.aiSummary?.text).toBe(
      "First account summary",
    );
    expect(database.articles.getArticle(secondUser.id, firstArticle.id)?.aiSummary?.text).toBe(
      "Second account summary",
    );
  });

  it("updates each reader's matches when a shared article changes", async () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
    const feedUrl = "https://publisher.example.test/revisions.xml";
    async function subscribe(name: string, pattern: string) {
      const session = await auth.register(name, "reader-password");
      if (!session) throw new Error("Missing reader");
      const userId = session.user.id;
      const folder = database.folders.createFolder(userId, { name: "News" });
      const feed = database.feeds.createFeed(userId, { feedUrl, folderId: folder.id });
      database.rules.createRule(userId, {
        name: "Hide matching headlines",
        folderId: folder.id,
        conditions: [{ field: "title", pattern }],
        conditionOperator: "and",
        action: "hide",
      });
      return { feed, unread: () => database.bootstrap.getBootstrap(userId).counts.unread };
    }

    const first = await subscribe("first-reader", "Draft");
    const second = await subscribe("second-reader", "Final");
    publishSharedArticle(database, first.feed.id, "Draft report");
    expect([first.unread(), second.unread()]).toEqual([0, 1]);
    publishSharedArticle(database, first.feed.id, "Final report");
    expect([first.unread(), second.unread()]).toEqual([1, 0]);
  });

  it("keeps another account's manually unread article unread when a shared feed moves", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const organizingUser = (await auth.register("organizing-reader", "reader-password"))?.user;
    const readingUser = (await auth.register("reading-reader", "reader-password"))?.user;
    if (!organizingUser || !readingUser) throw new Error("Test accounts were not created");
    cleanups.push(() => database.close());

    const originalFolder = database.folders.createFolder(organizingUser.id, { name: "Original" });
    const destinationFolder = database.folders.createFolder(organizingUser.id, {
      name: "Destination",
    });
    const parentFolder = database.folders.createFolder(organizingUser.id, { name: "Parent" });
    const feedUrl = "https://publisher.example.test/shared.xml";
    const organizingFeed = database.feeds.createFeed(organizingUser.id, {
      feedUrl,
      folderId: originalFolder.id,
    });
    const readingFeed = database.feeds.createFeed(readingUser.id, { feedUrl });
    publishSharedArticle(database, organizingFeed.id);
    const sharedArticleId = manuallyUnreadSharedArticle(database, readingUser.id, readingFeed.id);

    database.feeds.updateFeed(organizingUser.id, organizingFeed.id, {
      folderId: destinationFolder.id,
    });
    expect(database.articles.getArticle(readingUser.id, sharedArticleId)).toMatchObject({
      isRead: false,
    });

    database.folders.updateFolder(organizingUser.id, destinationFolder.id, {
      parentId: parentFolder.id,
    });
    expect(database.articles.getArticle(readingUser.id, sharedArticleId)).toMatchObject({
      isRead: false,
    });
  });

  it("does not reapply existing subscriber rules when another account joins a shared source", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const readingUser = (await auth.register("existing-reader", "reader-password"))?.user;
    const joiningUser = (await auth.register("joining-reader", "reader-password"))?.user;
    if (!readingUser || !joiningUser) throw new Error("Test accounts were not created");
    cleanups.push(() => database.close());

    const feedUrl = "https://publisher.example.test/archive.xml";
    const readingFeed = database.feeds.createFeed(readingUser.id, { feedUrl });
    publishSharedArticle(database, readingFeed.id);
    const sharedArticleId = manuallyUnreadSharedArticle(database, readingUser.id, readingFeed.id);

    const joiningFeed = database.feeds.createFeed(joiningUser.id, { feedUrl });

    expect(database.feeds.getFeed(joiningUser.id, joiningFeed.id)).toMatchObject({ totalCount: 1 });
    expect(database.articles.getArticle(readingUser.id, sharedArticleId)).toMatchObject({
      isRead: false,
    });
  });

  it("does not reapply existing subscriber rules while backfilling a resumed subscription", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const readingUser = (await auth.register("active-reader", "reader-password"))?.user;
    const resumingUser = (await auth.register("resuming-reader", "reader-password"))?.user;
    if (!readingUser || !resumingUser) throw new Error("Test accounts were not created");
    cleanups.push(() => database.close());

    const feedUrl = "https://publisher.example.test/resumed.xml";
    const readingFeed = database.feeds.createFeed(readingUser.id, { feedUrl });
    const pausedFeed = database.feeds.createFeed(resumingUser.id, { feedUrl, paused: true });
    publishSharedArticle(database, readingFeed.id);
    const sharedArticleId = manuallyUnreadSharedArticle(database, readingUser.id, readingFeed.id);

    database.feeds.updateFeed(resumingUser.id, pausedFeed.id, { paused: false });
    completeFeedRefresh(database.feeds, readingFeed.id, {
      httpStatus: 304,
      etag: null,
    });

    expect(database.feeds.getFeed(resumingUser.id, pausedFeed.id)).toMatchObject({ totalCount: 1 });
    expect(database.articles.getArticle(readingUser.id, sharedArticleId)).toMatchObject({
      isRead: false,
    });
  });

  it("delivers a shared refresh to eligible accounts when another account is full", async () => {
    const database = new AppDatabase(":memory:", 20, serverPolicy({ articlesPerAccount: 1 }));
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100, registrationMode: "open" });
    cleanups.push(() => database.close());

    const fullUser = (await auth.register("full-reader", "reader-password"))?.user;
    const availableUser = (await auth.register("available-reader", "reader-password"))?.user;
    if (!fullUser || !availableUser) throw new Error("Test accounts were not created");

    const fullFeed = database.feeds.createFeed(fullUser.id, {
      feedUrl: "https://publisher.example.test/full.xml",
    });
    completeFeedRefresh(database.feeds, fullFeed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Full account",
        siteUrl: null,
        articles: [
          {
            externalId: "existing",
            title: "Existing article",
            url: "https://publisher.example.test/existing",
            author: null,
            publishedAt: null,
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          },
        ],
      },
    });

    const sharedUrl = "https://publisher.example.test/shared.xml";
    const blockedFeed = database.feeds.createFeed(fullUser.id, { feedUrl: sharedUrl });
    const deliveredFeed = database.feeds.createFeed(availableUser.id, { feedUrl: sharedUrl });
    expect(
      completeFeedRefresh(database.feeds, deliveredFeed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: "Shared feed",
          siteUrl: null,
          articles: [
            {
              externalId: "shared",
              title: "Shared article",
              url: "https://publisher.example.test/shared",
              author: null,
              publishedAt: null,
              summary: "",
              imageUrl: null,
              feedContentHtml: null,
            },
          ],
        },
      }),
    ).toBe(true);

    expect(database.articles.listArticlePage(fullUser.id, { state: "all" }).articles).toMatchObject(
      [{ title: "Existing article" }],
    );
    expect(database.feeds.getFeed(fullUser.id, blockedFeed.id)).toMatchObject({
      totalCount: 0,
      lastErrorKind: null,
      deliveryError: expect.stringContaining("article limit"),
    });
    expect(database.feeds.subscriptionNeedsRefresh(blockedFeed.id)).toBe(true);
    expect(
      database.articles.listArticlePage(availableUser.id, { state: "all" }).articles,
    ).toMatchObject([{ title: "Shared article" }]);
    expect(database.feeds.getFeed(availableUser.id, deliveredFeed.id)).toMatchObject({
      lastErrorKind: null,
      lastHttpStatus: 200,
      deliveryError: null,
    });

    database.feeds.deleteFeed(fullUser.id, fullFeed.id);
    completeFeedRefresh(database.feeds, blockedFeed.id, {
      httpStatus: 304,
      etag: null,
    });
    expect(database.feeds.getFeed(fullUser.id, blockedFeed.id)).toMatchObject({
      deliveryError: null,
      totalCount: 1,
      unreadCount: 1,
    });
  });

  it("does not deliver to paused subscriptions until they resume", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const pausedUser = (await auth.register("paused-reader", "reader-password"))?.user;
    const activeUser = (await auth.register("active-reader", "reader-password"))?.user;
    if (!pausedUser || !activeUser) throw new Error("Test accounts were not created");
    cleanups.push(() => database.close());

    const feedUrl = "https://publisher.example.test/paused.xml";
    const pausedFeed = database.feeds.createFeed(pausedUser.id, { feedUrl, paused: true });
    const activeFeed = database.feeds.createFeed(activeUser.id, { feedUrl });
    completeFeedRefresh(database.feeds, activeFeed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Shared feed",
        siteUrl: null,
        articles: [
          {
            externalId: "shared",
            title: "Shared article",
            url: "https://publisher.example.test/shared",
            author: null,
            publishedAt: null,
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          },
        ],
      },
    });

    expect(
      database.articles.listArticlePage(pausedUser.id, { state: "all" }).articles,
    ).toHaveLength(0);
    expect(
      database.articles.listArticlePage(activeUser.id, { state: "all" }).articles,
    ).toHaveLength(1);

    database.feeds.updateFeed(pausedUser.id, pausedFeed.id, { paused: false });
    completeFeedRefresh(database.feeds, activeFeed.id, {
      httpStatus: 304,
      etag: null,
    });
    expect(
      database.articles.listArticlePage(pausedUser.id, { state: "all" }).articles,
    ).toMatchObject([{ title: "Shared article" }]);
  });

  it.each(["distinct", "equal", "missing"])(
    "delivers the same initial ten entries from cache with %s dates",
    async (dates) => {
      const database = new AppDatabase(":memory:");
      const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
      const firstUser = (await auth.register("cache-owner", "reader-password"))?.user;
      const secondUser = (await auth.register("cache-reader", "reader-password"))?.user;
      const pausedUser = (await auth.register("paused-cache-reader", "reader-password"))?.user;
      if (!firstUser || !secondUser || !pausedUser)
        throw new Error("Test accounts were not created");
      cleanups.push(() => database.close());

      const feedUrl = "https://publisher.example.test/archive.xml";
      const firstFeed = database.feeds.createFeed(firstUser.id, { feedUrl, title: "My archive" });
      const parsed = {
        title: "Shared archive",
        siteUrl: "https://publisher.example.test/",
        articles: Array.from({ length: 12 }, (_, index) => ({
          externalId: `article-${index + 1}`,
          title: `Article ${index + 1}`,
          url: `https://publisher.example.test/${index + 1}`,
          author: null,
          publishedAt:
            dates === "missing"
              ? null
              : new Date(Date.UTC(2026, 7, dates === "equal" ? 1 : index + 1)).toISOString(),
          summary: "",
          imageUrl: null,
          feedContentHtml: null,
        })),
      };
      completeFeedRefresh(database.feeds, firstFeed.id, {
        httpStatus: 200,
        etag: null,
        parsed,
      });

      const secondFeed = database.feeds.createFeed(secondUser.id, { feedUrl });
      expect(secondFeed.totalCount).toBe(10);
      expect(secondFeed.title).toBe("Shared archive");
      expect(database.feeds.getFeed(firstUser.id, firstFeed.id)?.title).toBe("My archive");
      const titles = (id: number) =>
        database.articles
          .listArticlePage(id, { state: "all" })
          .articles.map((article) => article.title);
      expect(titles(secondUser.id)).toEqual(titles(firstUser.id));
      expect(titles(secondUser.id)).toContain(dates === "distinct" ? "Article 12" : "Article 1");
      expect(database.feeds.subscriptionNeedsRefresh(secondFeed.id)).toBe(false);

      const pausedFeed = database.feeds.createFeed(pausedUser.id, { feedUrl, paused: true });
      expect(pausedFeed.totalCount).toBe(0);
      expect(database.feeds.subscriptionNeedsRefresh(pausedFeed.id)).toBe(true);

      completeFeedRefresh(database.feeds, firstFeed.id, {
        httpStatus: 304,
        etag: null,
      });
      expect(database.feeds.getFeed(secondUser.id, secondFeed.id)?.totalCount).toBe(10);
      expect(database.connection.prepare("SELECT COUNT(*) FROM articles").pluck().get()).toBe(12);
    },
  );

  it("keeps history and accepts reused publisher IDs after a feed changes source", () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const feed = database.feeds.createFeed(1, { feedUrl: "https://example.test/first.xml" });
    const publish = (name: string, ids: number[]) =>
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: name,
          siteUrl: null,
          articles: ids.map((id) => ({
            externalId: String(id),
            title: `${name} ${id}`,
            url: null,
            author: null,
            publishedAt: null,
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          })),
        },
      });
    publish(
      "First",
      Array.from({ length: 11 }, (_, i) => i + 1),
    );
    const titles = () =>
      database.articles.listArticlePage(1, { state: "all" }).articles.map((a) => a.title);
    expect(titles()).not.toContain("First 11");
    database.feeds.updateFeed(1, feed.id, { feedUrl: "https://example.test/second.xml" });
    publish("Second", [11]);
    expect(titles()).toContain("Second 11");
    expect(titles()).toContain("First 1");
  });

  it("shares web feeds only when their complete page selections match", async () => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const firstUser = (await auth.register("web-owner", "reader-password"))?.user;
    const secondUser = (await auth.register("web-reader", "reader-password"))?.user;
    if (!firstUser || !secondUser) throw new Error("Test accounts were not created");
    cleanups.push(() => database.close());

    const pageUrl = "https://publisher.example.test/releases";
    const config = {
      pageUrl,
      selectors: {
        item: "article",
        title: "h2",
        link: "a",
        date: null,
        author: null,
        summary: "p",
        image: null,
      },
    };
    const parsed = {
      title: "Releases",
      siteUrl: pageUrl,
      articles: [
        {
          externalId: "release-one",
          title: "Release one",
          url: `${pageUrl}/one`,
          author: null,
          publishedAt: null,
          summary: "First release",
          imageUrl: null,
          feedContentHtml: null,
        },
      ],
    };
    database.feeds.createWebFeed(firstUser.id, {
      title: "First selection",
      pageUrl,
      folderId: null,
      config,
      parsed,
    });
    database.feeds.createWebFeed(secondUser.id, {
      title: "Second selection",
      pageUrl,
      folderId: null,
      config,
      parsed,
    });
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(1);
    expect(database.connection.prepare("SELECT COUNT(*) FROM articles").pluck().get()).toBe(1);
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_articles").pluck().get()).toBe(2);

    database.feeds.createWebFeed(firstUser.id, {
      title: "Different selection",
      pageUrl,
      folderId: null,
      config: { ...config, selectors: { ...config.selectors, item: "li.release" } },
      parsed,
    });
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(2);
  });
});
