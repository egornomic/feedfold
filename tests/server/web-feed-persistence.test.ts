import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import type { ParsedFeed } from "../../src/server/features/feeds/publication.js";
import { FeedRefreshService } from "../../src/server/features/feeds/refresh.js";
import { DEFAULT_SERVER_POLICY } from "../../src/server/service-policy.js";
import type { WebFeedConfig } from "../../src/shared/api/web-feeds.js";
import type { Feed } from "../../src/shared/types.js";
import { completeFeedRefresh, failFeedRefresh } from "../helpers/feeds.js";
import { localFeedClients } from "../helpers/refresh.js";

function selection(feed: Feed, config: WebFeedConfig) {
  if (!feed.webSelectionId) throw new Error("Missing current selection");
  return { savedSelectionId: feed.webSelectionId, config };
}

const directories: string[] = [];
const TEST_USER_ID = 1;

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function temporaryDatabase(): Promise<AppDatabase> {
  const directory = await mkdtemp(join(tmpdir(), "feedfold-web-feed-test-"));
  directories.push(directory);
  return new AppDatabase(join(directory, "feedfold.db"));
}

function config(pageUrl: string, item = ".card"): WebFeedConfig {
  return {
    pageUrl,
    selectors: {
      item,
      title: "h2",
      link: "a",
      date: "time",
      author: ".author",
      summary: "p",
      image: "img",
    },
  };
}

function article(externalId: string, title: string, url: string) {
  return {
    externalId,
    title,
    url,
    author: null,
    publishedAt: null,
    summary: `${title} summary`,
    imageUrl: null,
    feedContentHtml: `<p>${title} body</p>`,
  };
}

describe("web feed persistence", () => {
  it("keeps a saved selection healthy when shutdown cancels its previous refresh", async () => {
    const database = new AppDatabase(":memory:");
    const loader = localFeedClients(database.quotas);
    const refresh = new FeedRefreshService(database, loader, 1);
    try {
      const active = database.feeds.createFeed(TEST_USER_ID, {
        feedUrl: "https://example.test/active.xml",
      });
      const pageUrl = "https://example.test/page";
      const parsed = {
        title: "Updates",
        siteUrl: pageUrl,
        articles: [article("one", "One", `${pageUrl}/one`)],
      };
      const queued = database.feeds.createWebFeed(TEST_USER_ID, {
        httpStatus: 200,
        title: parsed.title,
        config: config(pageUrl),
        folderId: null,
        parsed,
      });
      refresh.request([active.id, queued.id]);
      expect(database.feeds.getFeed(TEST_USER_ID, queued.id)?.refreshing).toBe(true);
      database.feeds.updateWebFeedSelection(
        TEST_USER_ID,
        queued.id,
        selection(queued, config(pageUrl)),
        { parsed: parsed, httpStatus: 200 },
      );
      await refresh.stop();
      expect(database.feeds.getFeed(TEST_USER_ID, queued.id)).toMatchObject({
        refreshing: false,
        lastError: null,
        lastMatchCount: 1,
      });
    } finally {
      await refresh.stop();
      database.close();
    }
  });

  it("limits web subscriptions per account, including paused and shared feeds, while desktop stays unrestricted", async () => {
    const limit = 2;
    const database = new AppDatabase(":memory:", 20, {
      ...DEFAULT_SERVER_POLICY,
      maxWebFeedsPerAccount: limit,
    });
    const desktopDatabase = new AppDatabase(":memory:");
    try {
      const auth = new AuthService(database.auth, 20, {
        maxAccounts: 100,
        registrationMode: "open",
      });
      await auth.register("reader", "reader-password");
      const otherReader = await auth.register("other-reader", "reader-password");
      if (!otherReader) throw new Error("Could not register the other reader");
      const input = (index: number) => {
        const pageUrl = `https://example.test/updates/${index}`;
        return {
          title: "Updates",
          folderId: null,
          config: config(pageUrl),
          httpStatus: 200,
          parsed: {
            title: "Updates",
            siteUrl: pageUrl,
            articles: [article("one", "One", `${pageUrl}/one`)],
          },
        };
      };
      const first = database.feeds.createWebFeed(1, input(0));
      const second = database.feeds.createWebFeed(1, input(1));
      database.feeds.updateFeed(1, first.id, { paused: true });
      expect(() => database.feeds.createWebFeed(1, input(2))).toThrow(
        `This account can subscribe to up to ${limit} web feeds.`,
      );
      const shared = database.feeds.createWebFeed(otherReader.user.id, input(0));
      expect(database.sources.sourceIdForFeed(shared.id)).toBe(
        database.sources.sourceIdForFeed(first.id),
      );
      const rss = database.feeds.createFeed(1, { feedUrl: "https://example.test/rss" });
      const changed = input(3);
      database.feeds.updateWebFeedSelection(
        1,
        second.id,
        selection(second, changed.config),
        changed,
      );
      expect(database.feeds.webFeedSelection(1, second.id).config).toEqual(changed.config);
      database.feeds.deleteFeed(1, first.id);
      const replacement = database.feeds.createWebFeed(1, input(2));
      expect(new Set(database.feeds.listFeeds(1).map((feed) => feed.id))).toEqual(
        new Set([second.id, rss.id, replacement.id]),
      );
      for (let index = 0; index < 4; index += 1) {
        desktopDatabase.feeds.createWebFeed(1, input(index));
      }
      expect(desktopDatabase.feeds.listFeeds(1)).toHaveLength(4);
    } finally {
      database.close();
      desktopDatabase.close();
    }
  });

  it("updates the thumbnail when a web entry's image alone changes", async () => {
    const database = await temporaryDatabase();
    const pageUrl = "https://example.test/updates";
    const item = article("one", "One", `${pageUrl}/one`);
    const parsed = { title: "News", siteUrl: pageUrl, articles: [item] };
    try {
      const feed = database.feeds.createWebFeed(1, {
        httpStatus: 200,
        title: parsed.title,
        folderId: null,
        config: config(pageUrl),
        parsed,
      });
      const [original] = database.articles.listArticlePage(1, { state: "all" }).articles;
      if (!original) throw new Error("No article delivered");
      for (const imageUrl of [`${pageUrl}/cover.jpg`, `${pageUrl}/new.jpg`, null]) {
        completeFeedRefresh(database, feed.id, {
          httpStatus: 200,
          etag: null,
          parsed: { ...parsed, articles: [{ ...item, imageUrl }] },
        });
        expect(database.articles.getArticle(1, original.id)?.imageUrl).toBe(imageUrl);
      }
    } finally {
      database.close();
    }
  });

  it("limits a new page subscription without importing the skipped backlog later", async () => {
    const database = await temporaryDatabase();
    const pageUrl = "https://example.test/updates";
    try {
      const initialArticles = Array.from({ length: 12 }, (_, index) => {
        const number = index + 1;
        return article(`web:${number}`, `Update ${number}`, `${pageUrl}/${number}`);
      });
      const feed = database.feeds.createWebFeed(TEST_USER_ID, {
        httpStatus: 200,
        title: "Updates",
        folderId: null,
        config: config(pageUrl),
        parsed: { title: "Updates", siteUrl: pageUrl, articles: initialArticles },
      });

      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)?.totalCount).toBe(10);
      expect(
        database.articles
          .listArticlePage(TEST_USER_ID, { state: "all", feedId: feed.id })
          .articles.map(({ title }) => title)
          .sort(),
      ).toEqual(Array.from({ length: 10 }, (_, index) => `Update ${index + 1}`).sort());

      completeFeedRefresh(database, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: "Updates",
          siteUrl: pageUrl,
          articles: [article("web:new", "New update", `${pageUrl}/new`), ...initialArticles],
        },
      });

      const refreshedTitles = database.articles
        .listArticlePage(TEST_USER_ID, { state: "all", feedId: feed.id })
        .articles.map(({ title }) => title);
      expect(refreshedTitles).toHaveLength(11);
      expect(refreshedTitles).toContain("New update");
      expect(refreshedTitles).not.toContain("Update 11");
      expect(refreshedTitles).not.toContain("Update 12");
    } finally {
      database.close();
    }
  });

  it.each([false, true])(
    "keeps a saved link and downloaded text through a repair (shared selection: %s)",
    async (shared) => {
      const database = await temporaryDatabase();
      try {
        const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
        await auth.register("reader", "reader-password");
        const other = await auth.register("neighbor", "reader-password");
        if (!other) throw new Error("Missing reader");
        const pageUrl = "https://example.test/updates";
        const item = article(`${pageUrl}/story`, "Original", `${pageUrl}/story`);
        const parsed = { title: "News", siteUrl: pageUrl, articles: [item] };
        const input = {
          title: "Updates",
          config: config(pageUrl),
          folderId: null,
          httpStatus: 200,
          parsed,
        };
        const feed = database.feeds.createWebFeed(1, input);
        if (shared) database.feeds.createWebFeed(other.user.id, input);
        const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
        if (!story) throw new Error("Missing story");
        database.articles.updateArticleState(1, story.id, { isRead: true, isSaved: true });
        database.extractions.requestExtraction(1, story.id);
        const job = database.extractions.claimExtraction(story.id);
        if (!job) throw new Error("Missing extraction request");
        database.extractions.completeExtraction(job, {
          status: "complete",
          error: null,
          contentSource: "article",
          contentHtml: "<p>Full story</p>",
          imageUrl: null,
        });

        database.feeds.updateWebFeedSelection(
          1,
          feed.id,
          selection(feed, config(pageUrl, "article")),
          {
            httpStatus: 200,
            parsed: {
              ...parsed,
              articles: [
                article(item.externalId, "Corrected", item.url),
                article("new", "Next", `${pageUrl}/next`),
              ],
            },
          },
        );
        expect(database.articles.getArticle(1, story.id)).toMatchObject({
          title: shared ? "Original" : "Corrected",
          summary: shared ? "Original summary" : "Corrected summary",
          feedId: feed.id,
          contentHtml: "<p>Full story</p>",
          isRead: true,
          isSaved: true,
        });
        expect(database.getBootstrap(1).counts).toEqual({ all: 2, unread: 1, saved: 1 });
        if (shared) {
          expect(database.articles.getArticle(other.user.id, story.id)).toMatchObject({
            title: "Original",
            isRead: false,
            isSaved: false,
          });
          expect(database.getBootstrap(other.user.id).counts.all).toBe(1);
        }
        database.feeds.deleteFeed(1, feed.id);
        expect(database.articles.getArticle(1, story.id)).toMatchObject({
          feedId: null,
          contentHtml: "<p>Full story</p>",
          isSaved: true,
        });

        // A later subscription already has the same link when the reader
        // switches back to the selection that supplied the bookmark.
        const later = database.feeds.createWebFeed(1, {
          ...input,
          config: config(pageUrl, ".post"),
        });
        const [current] = database.articles.listArticlePage(1, { state: "all" }).articles;
        if (!current) throw new Error("Missing current story");
        database.feeds.updateWebFeedSelection(
          1,
          later.id,
          selection(later, shared ? input.config : config(pageUrl, "article")),
          { parsed: parsed, httpStatus: 200 },
        );
        expect(database.articles.listArticlePage(1, { state: "all" }).articles).toMatchObject([
          { id: current.id, isRead: false, isSaved: false },
        ]);
        expect(database.articles.getArticle(1, story.id)).toMatchObject({
          feedId: null,
          isRead: true,
          isSaved: true,
          contentHtml: "<p>Full story</p>",
        });
        expect(database.connection.pragma("foreign_key_check")).toEqual([]);
      } finally {
        database.close();
      }
    },
  );

  it("atomically saves selections and refreshes stable items without losing history or state", async () => {
    const database = await temporaryDatabase();
    const pageUrl = "https://example.test/releases";
    try {
      const folder = database.folders.createFolder(TEST_USER_ID, { name: "Releases" });
      const initial: ParsedFeed = {
        title: "Example releases",
        siteUrl: pageUrl,
        articles: [
          article("web:first", "Shared title", "https://example.test/releases/one"),
          article("web:second", "Shared title", "https://example.test/releases/two"),
          article("web:duplicate-link", "Repeated card", "https://example.test/releases/one"),
        ],
      };
      const feed = database.feeds.createWebFeed(TEST_USER_ID, {
        httpStatus: 200,
        title: "Tracked releases",
        folderId: folder.id,
        config: config(pageUrl),
        parsed: initial,
      });

      expect(feed).toMatchObject({
        title: "Tracked releases",
        folderId: folder.id,
        sourceKind: "web",
        pollIntervalMinutes: 180,
        lastErrorKind: null,
        lastMatchCount: 3,
        totalCount: 2,
      });
      const record = database.sources.getRefreshCandidates([feed.id])[0];
      expect(record).toMatchObject({
        sourceKind: "web",
        feedIds: [feed.id],
        webConfig: config(pageUrl),
      });
      if (record?.sourceKind !== "web") throw new Error("Expected a stored web feed config");
      expect(database.feeds.webFeedSelection(TEST_USER_ID, feed.id).config).toEqual(
        config(pageUrl),
      );
      expect(() => database.feeds.webFeedSelection(999, feed.id)).toThrow("Feed was not found.");

      const initialArticles = database.articles.listArticlePage(TEST_USER_ID, {
        state: "all",
      }).articles;
      expect(initialArticles).toHaveLength(2);
      expect(initialArticles.map(({ url }) => url)).toEqual([
        "https://example.test/releases/two",
        "https://example.test/releases/one",
      ]);
      for (const stored of initialArticles) {
        expect(stored.publishedAt).toBe(stored.discoveredAt);
      }

      const first = initialArticles.find(({ url }) => url === "https://example.test/releases/one");
      if (!first) throw new Error("Expected the first web article");
      database.articles.updateArticleState(TEST_USER_ID, first.id, {
        isRead: true,
        isSaved: true,
      });
      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)?.lastPostAt).toBe(
        initialArticles[0]?.publishedAt,
      );

      const refreshId = database.sources.claimRefresh(record.id);
      if (!refreshId) throw new Error("Missing original refresh");
      const revised: ParsedFeed = {
        title: "Example releases",
        siteUrl: pageUrl,
        articles: [
          {
            ...article("web:first", "Corrected title", "https://example.test/releases/one"),
            summary: "Corrected summary",
          },
          article("web:third", "Corrected title", "https://example.test/releases/three"),
        ],
      };
      database.connection
        .prepare(
          `UPDATE feed_sources
           SET poll_interval_minutes = 5
           WHERE id = (SELECT source_id FROM feeds WHERE id = ?)`,
        )
        .run(feed.id);
      expect(
        database.feeds.updateWebFeedSelection(
          TEST_USER_ID,
          feed.id,
          selection(feed, config(pageUrl, "article.release")),
          { parsed: revised, httpStatus: 200 },
        ),
      ).toMatchObject({ lastMatchCount: 2, totalCount: 3, pollIntervalMinutes: 180 });

      expect(database.sources.getRefreshCandidates([feed.id])[0]).toMatchObject({
        sourceKind: "web",
        webConfig: config(pageUrl, "article.release"),
        feedIds: [feed.id],
      });
      const corrected = database.articles
        .listArticlePage(TEST_USER_ID, { state: "all" })
        .articles.find(({ url }) => url === first.url);
      expect(corrected).toMatchObject({
        id: first.id,
        title: "Corrected title",
        summary: "Corrected summary",
        isRead: true,
        isSaved: true,
      });
      expect(
        database.articles
          .listArticlePage(TEST_USER_ID, { state: "all" })
          .articles.map(({ url }) => url)
          .sort(),
      ).toEqual([
        "https://example.test/releases/one",
        "https://example.test/releases/three",
        "https://example.test/releases/two",
      ]);

      failFeedRefresh(database, feed.id, {
        httpStatus: 200,
        error: "Stale selection failed",
        errorKind: "selection_broken",
        refreshId,
      });
      completeFeedRefresh(database, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: "Stale result",
          siteUrl: pageUrl,
          articles: [article("web:stale", "Stale article", "https://example.test/releases/stale")],
        },
        refreshId,
      });
      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
        lastErrorKind: null,
        lastMatchCount: 2,
        totalCount: 3,
      });
      expect(
        database.articles
          .listArticlePage(TEST_USER_ID, { state: "all" })
          .articles.some(({ url }) => url === "https://example.test/releases/stale"),
      ).toBe(false);

      database.sources.claimRefresh(database.sources.sourceIdForFeed(feed.id));
      failFeedRefresh(database, feed.id, {
        httpStatus: null,
        error: "The page could not be reached",
        errorKind: "network",
      });
      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
        lastErrorKind: "network",
        lastMatchCount: 2,
        totalCount: 3,
      });
      database.sources.claimRefresh(database.sources.sourceIdForFeed(feed.id));
      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
        refreshing: true,
        lastErrorKind: "network",
      });
      failFeedRefresh(database, feed.id, {
        httpStatus: 200,
        error: "The saved page selection no longer matches meaningful items",
        errorKind: "selection_broken",
      });
      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
        lastErrorKind: "selection_broken",
        lastMatchCount: 0,
        totalCount: 3,
      });

      completeFeedRefresh(database, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: revised,
      });
      expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
        lastErrorKind: null,
        lastError: null,
        lastMatchCount: 2,
        totalCount: 3,
      });

      expect(() =>
        database.feeds.updateFeed(TEST_USER_ID, feed.id, {
          feedUrl: "https://example.test/other-page",
        }),
      ).toThrow("To change a web feed URL, edit its page selection.");
      expect(
        database.feeds.updateFeed(TEST_USER_ID, feed.id, { title: "Renamed web feed" }),
      ).toMatchObject({ title: "Renamed web feed", feedUrl: pageUrl });
      expect(database.opml.export(TEST_USER_ID)).not.toContain(pageUrl);

      const sourceId = database.sources.sourceIdForFeed(feed.id);
      expect(database.feeds.deleteFeed(TEST_USER_ID, feed.id)).toBe(true);
      expect(() => database.feeds.webFeedSelection(TEST_USER_ID, feed.id)).toThrow(
        "Feed was not found.",
      );
      expect(database.articles.getArticle(TEST_USER_ID, first.id)).toMatchObject({
        feedId: null,
        isSaved: true,
      });
      database.articles.updateArticleState(TEST_USER_ID, first.id, { isSaved: false });
      expect(
        database.connection.prepare("SELECT 1 FROM feed_sources WHERE id = ?").get(sourceId),
      ).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("uses settings only as the starting interval for new feeds", async () => {
    const directory = await mkdtemp(join(tmpdir(), "feedfold-web-feed-schedule-test-"));
    directories.push(directory);
    const path = join(directory, "feedfold.db");
    const pageUrl = "https://example.test/publications";
    const database = new AppDatabase(path);
    const webFeed = database.feeds.createWebFeed(TEST_USER_ID, {
      httpStatus: 200,
      title: "Publications",
      folderId: null,
      config: config(pageUrl),
      parsed: {
        title: "Publications",
        siteUrl: pageUrl,
        articles: [article("web:first", "First paper", `${pageUrl}/first`)],
      },
    });
    const publishedFeed = database.feeds.createFeed(TEST_USER_ID, {
      title: "Published feed",
      feedUrl: "https://example.test/feed.xml",
    });

    expect(webFeed.pollIntervalMinutes).toBe(180);
    expect(publishedFeed.pollIntervalMinutes).toBe(30);

    database.settings.updateSettings(TEST_USER_ID, { pollIntervalMinutes: 360 });
    const laterFeed = database.feeds.createFeed(TEST_USER_ID, {
      title: "Later published feed",
      feedUrl: "https://example.test/later.xml",
    });
    expect(database.feeds.getFeed(TEST_USER_ID, webFeed.id)?.pollIntervalMinutes).toBe(180);
    expect(database.feeds.getFeed(TEST_USER_ID, publishedFeed.id)?.pollIntervalMinutes).toBe(30);
    expect(laterFeed.pollIntervalMinutes).toBe(360);

    database.connection
      .prepare(
        `UPDATE feed_sources SET last_attempt_at = ?, next_poll_at = ?
         WHERE id = (SELECT source_id FROM feeds WHERE id = ?)`,
      )
      .run("2026-07-27T12:00:00.000Z", "2026-07-27T12:20:00.000Z", webFeed.id);
    database.close();

    const migrated = new AppDatabase(path);
    try {
      expect(migrated.feeds.getFeed(TEST_USER_ID, webFeed.id)).toMatchObject({
        pollIntervalMinutes: 180,
        nextPollAt: "2026-07-27T12:20:00.000Z",
      });
    } finally {
      migrated.close();
    }
  });

  it("does not create a web feed without a usable initial selection", async () => {
    const database = await temporaryDatabase();
    const pageUrl = "https://example.test/jobs";
    try {
      expect(() =>
        database.feeds.createWebFeed(TEST_USER_ID, {
          title: "Jobs",
          folderId: null,
          config: config(pageUrl),
          httpStatus: 200,
          parsed: { title: "Jobs", siteUrl: pageUrl, articles: [] },
        }),
      ).toThrow("This selection does not match any entries. Choose another entry group.");
      expect(database.feeds.listFeeds(TEST_USER_ID)).toEqual([]);

      const published = database.feeds.createFeed(TEST_USER_ID, {
        title: "Published feed",
        feedUrl: "https://example.test/feed.xml",
      });
      expect(published).toMatchObject({
        sourceKind: "published",
        lastErrorKind: null,
        lastMatchCount: null,
      });
      expect(database.sources.getRefreshCandidates([published.id])[0]).toMatchObject({
        sourceKind: "published",
        webConfig: null,
      });
      expect(() =>
        database.feeds.updateWebFeedSelection(
          TEST_USER_ID,
          published.id,
          { config: config("https://example.test/feed.xml"), savedSelectionId: "unknown" },
          {
            httpStatus: 200,
            parsed: {
              title: "Not web",
              siteUrl: null,
              articles: [article("one", "One", "https://example.test/one")],
            },
          },
        ),
      ).toThrow("Choose a web feed before editing a page selection.");
      const exported = database.opml.export(TEST_USER_ID);
      expect(exported).toContain('title="Published feed"');
      expect(exported).toContain('xmlUrl="https://example.test/feed.xml"');
    } finally {
      database.close();
    }
  });
});
