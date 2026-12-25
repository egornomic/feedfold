import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { DESKTOP_POLICY, serverPolicy } from "../../src/server/service-policy.js";
import type { Article, ArticlePage, BootstrapData } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { completeFeedRefresh } from "../helpers/feeds.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function savedReader(path = ":memory:", policy = DESKTOP_POLICY) {
  const database = new AppDatabase(path, 30, policy);
  const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
  const reader = await auth.register("collector", "reader-password");
  const stranger = await auth.register("other-reader", "reader-password");
  if (!reader || !stranger) throw new Error("Accounts were not created");
  const { app, close } = await createTestApp(database, auth);
  cleanups.push(() => database.close(), close);
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const request = (path: string, method = "GET", body?: unknown, token = reader.token) =>
    fetch(origin + path, {
      method,
      headers: {
        cookie: `feedfold_session=${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const feed = database.feeds.createFeed(reader.user.id, {
    title: "Collected essays",
    feedUrl: "https://essays.example.test/feed",
  });
  const essay = (title: string) => ({
    externalId: title,
    title,
    url: null,
    author: "Writer",
    publishedAt: null,
    summary: title,
    imageUrl: null,
    feedContentHtml: `<p>${title} in full.</p>`,
  });
  const parsed = {
    title: feed.title,
    siteUrl: null,
    articles: ["First essay", "Second essay"].map(essay),
  };
  completeFeedRefresh(database.feeds, feed.id, {
    httpStatus: 200,
    etag: null,
    parsed,
  });
  const articles = ((await (await request("/api/articles?state=all")).json()) as ArticlePage)
    .articles;
  for (const article of articles) {
    expect(
      (await request(`/api/articles/${article.id}/state`, "PATCH", { isSaved: true })).status,
    ).toBe(200);
  }
  return {
    database,
    reader,
    stranger,
    feed,
    articles,
    request,
    deliverAnotherArticle(feedId: number) {
      completeFeedRefresh(database.feeds, feedId, {
        httpStatus: 200,
        etag: null,
        parsed: { ...parsed, articles: [essay("Third essay")] },
      });
      return database.feeds.getFeed(reader.user.id, feedId);
    },
    saved: async () =>
      (
        (await (
          await request("/api/articles?state=saved&includeContent=true")
        ).json()) as ArticlePage
      ).articles,
    parsed,
  };
}

describe("account-owned Saved", () => {
  it("keeps saved essays from removed subscriptions in the recovery database", async () => {
    const { database, feed, request, saved } = await savedReader();
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    const before = await saved();
    expect(before).toHaveLength(2);
    database.connection.exec(
      await readFile(new URL("../../scripts/sanitize-youtube-backup.sql", import.meta.url), "utf8"),
    );
    expect(await saved()).toEqual(before);
  });

  it("restores a paused RSS feed even if no reader yet owns its articles", async () => {
    const { database, feed, request, stranger, articles } = await savedReader();
    const paused = database.feeds.createFeed(stranger.user.id, {
      feedUrl: feed.feedUrl,
      paused: true,
    });
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    for (const { id } of articles) {
      expect((await request(`/api/articles/${id}/state`, "PATCH", { isSaved: false })).status).toBe(
        200,
      );
    }
    database.connection.exec(
      await readFile(new URL("../../scripts/sanitize-youtube-backup.sql", import.meta.url), "utf8"),
    );
    const resumed = await request(
      `/api/feeds/${paused.id}`,
      "PATCH",
      { paused: false },
      stranger.token,
    );
    expect(await resumed.json()).toMatchObject({ totalCount: 2, unreadCount: 2 });
    const page = await request("/api/articles?state=all", "GET", undefined, stranger.token);
    expect(await page.json()).toMatchObject({
      articles: articles.map(({ id }) => ({ id, isSaved: false })),
    });
  });

  it("keeps the full feed for a paused subscriber when another reader removes a save", async () => {
    const { database, stranger, feed, articles, request } = await savedReader();
    const paused = database.feeds.createFeed(stranger.user.id, {
      feedUrl: feed.feedUrl,
      paused: true,
    });
    const article = articles[0];
    if (!article) throw new Error("No article delivered");
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    const detail = `/api/articles/${article.id}`;
    expect((await request(`${detail}/state`, "PATCH", { isSaved: false })).status).toBe(200);
    expect((await request(detail)).status).toBe(404);

    database.feeds.updateFeed(stranger.user.id, paused.id, { paused: false });
    completeFeedRefresh(database.feeds, paused.id, {
      httpStatus: 304,
      etag: null,
    });
    const response = await request("/api/articles?state=all", "GET", undefined, stranger.token);
    expect((await response.json()).articles).toMatchObject(
      articles.map(({ id }) => ({ id, isSaved: false })),
    );
  });

  it("updates both deliveries after resubscribing without changing another reader's copy", async () => {
    const { database, reader, stranger, feed, request, articles, saved } = await savedReader();
    const article = articles[0];
    if (!article) throw new Error("No article delivered");
    const savedIds = async () => (await saved()).map(({ id }) => id);
    const original = await savedIds();
    const subscription = { feedUrl: feed.feedUrl };
    database.feeds.createFeed(stranger.user.id, subscription);
    database.feeds.updateFeed(reader.user.id, feed.id, { feedUrl: "https://example.test/new" });
    database.connection
      .prepare("UPDATE feed_articles SET delivered_at = '2000-01-01' WHERE feed_id = ?")
      .run(feed.id);
    const returned = database.feeds.createFeed(reader.user.id, subscription);
    expect(await savedIds()).toEqual(original);
    const filtered = await request(`/api/articles?state=saved&feedId=${returned.id}`);
    expect((await filtered.json()).articles).toMatchObject(
      original.map((id) => ({ id, feedId: returned.id })),
    );
    for (const isRead of [true, false]) {
      const response = await request(`/api/articles/${article.id}/state`, "PATCH", { isRead });
      expect(response.status).toBe(200);
      for (const feedId of [feed.id, returned.id]) {
        const page = await request(`/api/articles?state=all&feedId=${feedId}`);
        expect((await page.json()).articles).toContainEqual(
          expect.objectContaining({ id: article.id, isRead, feedId }),
        );
      }
      expect(database.articles.getArticle(stranger.user.id, article.id)?.isRead).toBe(false);
    }
  });

  it("adds a second subscription immediately, keeping manual choices, unique pages and folder counts", async () => {
    const { database, reader, stranger, feed, request, articles, deliverAnotherArticle } =
      await savedReader(":memory:", serverPolicy({ articlesPerAccount: 2 }));
    const first = articles[0];
    if (!first) throw new Error("Missing first article");
    const userId = reader.user.id;
    const root = database.folders.createFolder(userId, { name: "Reading" });
    const child = database.folders.createFolder(userId, { name: "Reviews", parentId: root.id });
    const criteria = {
      feedId: null,
      folderId: null,
      conditions: [{ field: "title", pattern: "essay" }],
      conditionOperator: "and",
    };
    expect(
      (
        await request("/api/rules", "POST", {
          ...criteria,
          name: "Read essays",
          action: "mark_read",
        })
      ).status,
    ).toBe(200);
    expect(database.articles.getArticle(userId, first.id)?.isRead).toBe(true);
    expect(
      (await request(`/api/articles/${first.id}/state`, "PATCH", { isRead: false, isSaved: false }))
        .status,
    ).toBe(200);
    database.feeds.createFeed(stranger.user.id, { feedUrl: feed.feedUrl });
    database.feeds.updateFeed(userId, feed.id, {
      feedUrl: "https://example.test/moved",
      folderId: root.id,
    });
    const returned = database.feeds.createFeed(userId, {
      feedUrl: feed.feedUrl,
      folderId: child.id,
    });
    expect(returned).toMatchObject({ totalCount: 2, unreadCount: 1 });
    const sidebar = async () => (await (await request("/api/bootstrap")).json()) as BootstrapData;
    expect(await sidebar()).toMatchObject({
      counts: { all: 2, unread: 1, saved: 1 },
      feeds: [
        { totalCount: 2, unreadCount: 1 },
        { totalCount: 2, unreadCount: 1 },
      ],
      folders: [{ unreadCount: 1 }, { unreadCount: 1 }],
    });
    expect(await (await request("/api/rules/preview", "POST", criteria)).json()).toMatchObject({
      total: 2,
      matchedCount: 2,
    });
    expect(database.rules.listRules(userId)).toMatchObject([{ matchedCount: 2 }]);
    expect(deliverAnotherArticle(feed.id)).toMatchObject({
      totalCount: 2,
      deliveryError: expect.stringContaining("article limit"),
    });
    const queue = `/api/articles?state=all&folderId=${root.id}&limit=1`;
    const page = (await (await request(queue)).json()) as ArticlePage;
    const next = (await (
      await request(`${queue}&cursor=${page.nextCursor}`)
    ).json()) as ArticlePage;
    expect([...page.articles, ...next.articles].map(({ id }) => id)).toEqual(
      articles.map(({ id }) => id),
    );
    expect(next.nextCursor).toBeNull();

    // Hide the article only in the first subscription. The other delivery
    // remains visible and the shared read action still affects both.
    expect(
      (
        await request("/api/rules", "POST", {
          ...criteria,
          feedId: feed.id,
          action: "hide",
          name: "Hide original",
        })
      ).status,
    ).toBe(200);
    expect(await (await request("/api/articles?state=unread")).json()).toMatchObject({
      articles: [
        {
          id: first.id,
          feedId: returned.id,
          memberships: [
            { feedId: feed.id, visible: false },
            { feedId: returned.id, visible: true },
          ],
        },
      ],
    });
    expect(
      await (await request(`/api/articles?state=hidden&feedId=${feed.id}`)).json(),
    ).toMatchObject({
      articles: articles.map(({ id }) => ({ id, feedId: feed.id })),
    });
    for (const scope of ["", `&folderId=${root.id}`]) {
      const linked = await request(`/api/articles?state=unread&anchorId=${first.id}${scope}`);
      expect(await linked.json()).toMatchObject({
        anchorIndex: 0,
        articles: [{ id: first.id, feedId: returned.id }],
      });
    }
    expect((await (await request(`/api/articles/${first.id}`)).json()).feedId).toBe(returned.id);
    expect(
      await (await request("/api/articles/mark-read", "POST", { articleIds: [first.id] })).json(),
    ).toEqual({ updated: 1 });
    expect((await sidebar()).counts).toEqual({ all: 2, unread: 0, saved: 1 });
    expect(database.articles.getArticle(stranger.user.id, first.id)).toMatchObject({
      isRead: false,
      isSaved: false,
    });
    expect((await request(`/api/feeds/${returned.id}`, "DELETE")).status).toBe(204);
    expect((await sidebar()).counts).toEqual({ all: 0, unread: 0, saved: 1 });
    expect(database.articles.getArticle(userId, first.id)).toMatchObject({
      isRead: true,
      feedId: feed.id,
    });
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    expect((await request(`/api/articles/${first.id}`)).status).toBe(404);
    expect((await sidebar()).counts.saved).toBe(1);
  });

  it("stops pending and in-flight extraction when only the publisher retains the article", async () => {
    const { database, reader, stranger, feed, articles, request } = await savedReader();
    const [queued, active] = articles;
    if (!queued || !active) throw new Error("Missing essays");
    const paused = database.feeds.createFeed(stranger.user.id, {
      feedUrl: feed.feedUrl,
      paused: true,
    });
    for (const { id } of articles)
      expect(database.extractions.requestExtraction(reader.user.id, id)).toBe(true);
    const job = database.extractions.claimExtraction(active.id);
    if (!job) throw new Error("Missing extraction request");
    database.feeds.deleteFeed(reader.user.id, feed.id);
    expect(database.extractions.getPendingExtractionIds()).toEqual([queued.id]);
    for (const { id } of articles) {
      expect((await request(`/api/articles/${id}/state`, "PATCH", { isSaved: false })).status).toBe(
        200,
      );
    }
    expect(database.extractions.getPendingExtractionIds()).toEqual([]);
    database.extractions.completeExtraction(job, {
      contentHtml: "<p>Late</p>",
      contentSource: "article",
      imageUrl: null,
      status: "complete",
      error: null,
    });
    database.feeds.updateFeed(stranger.user.id, paused.id, { paused: false });
    completeFeedRefresh(database.feeds, paused.id, {
      httpStatus: 304,
      etag: null,
    });
    for (const { id } of articles) {
      expect(database.articles.getArticle(stranger.user.id, id)).toMatchObject({
        contentHtml: null,
        extractionStatus: "feed",
      });
    }
  });

  it("checks extraction space for the requester independently of another owner's limit", async () => {
    const { database, reader, stranger, feed, articles, parsed } = await savedReader(
      ":memory:",
      serverPolicy({ storedBytesPerAccount: 5 * 1024 * 1024 + 1024 }),
    );
    const first = articles[0];
    const sample = parsed.articles[0];
    if (!first || !sample) throw new Error("Missing article");
    database.feeds.createFeed(stranger.user.id, { feedUrl: feed.feedUrl });
    const extra = database.feeds.createFeed(stranger.user.id, {
      feedUrl: "https://example.test/extra",
    });
    completeFeedRefresh(database.feeds, extra.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        ...parsed,
        articles: [{ ...sample, title: "Extra", feedContentHtml: "x".repeat(2048) }],
      },
    });
    expect(() => database.extractions.requestExtraction(stranger.user.id, first.id)).toThrow(
      "stored-data limit",
    );
    expect(database.extractions.requestExtraction(reader.user.id, first.id)).toBe(true);
    const job = database.extractions.claimExtraction(first.id);
    if (!job) throw new Error("Missing extraction request");
    database.extractions.completeExtraction(job, {
      contentHtml: "<p>Shared text.</p>",
      contentSource: "article",
      imageUrl: null,
      status: "complete",
      error: null,
    });
    expect(database.articles.getArticle(stranger.user.id, first.id)?.contentHtml).toBe(
      "<p>Shared text.</p>",
    );
  });

  it("updates saved membership and returns matching collection counts over HTTP", async () => {
    const { articles, request } = await savedReader();
    const article = articles[0];
    if (!article) throw new Error("Articles were not delivered");
    const unsaved = await request(`/api/articles/${article.id}/state`, "PATCH", {
      isSaved: false,
    });
    expect(unsaved.status).toBe(200);
    expect(await unsaved.json()).toMatchObject({ id: article.id, isSaved: false });
    const collection = (await (await request("/api/articles?state=saved")).json()) as ArticlePage;
    expect(collection.articles.map(({ id }) => id)).not.toContain(article.id);
    expect(collection.articles).toHaveLength(1);
    expect(await (await request("/api/bootstrap")).json()).toMatchObject({
      counts: { saved: 1 },
    });
    const saved = await request(`/api/articles/${article.id}/state`, "PATCH", {
      isSaved: true,
      isRead: true,
    });
    expect(saved.status).toBe(200);
    const updated = await saved.json();
    expect(updated).toMatchObject({ id: article.id, isSaved: true, isRead: true });
    expect(await (await request(`/api/articles/${article.id}`)).json()).toEqual(updated);
    expect(await (await request("/api/articles?state=saved")).json()).toMatchObject({
      articles: [
        { id: article.id, isSaved: true, isRead: true },
        { isSaved: true, isRead: false },
      ],
    });
    expect(await (await request("/api/bootstrap")).json()).toMatchObject({
      counts: { saved: 2 },
    });
  });

  it.each(["unsubscribe", "delete account"])(
    "prunes unsaved content after the final subscriber leaves through %s",
    async (action) => {
      const { database, reader, stranger, feed, articles, request, saved } = await savedReader();
      const kept = articles[0];
      const discarded = articles[1];
      if (!kept || !discarded) throw new Error("Articles were not delivered");
      expect(
        (await request(`/api/articles/${discarded.id}/state`, "PATCH", { isSaved: false })).status,
      ).toBe(200);
      const otherFeed = database.feeds.createFeed(stranger.user.id, { feedUrl: feed.feedUrl });
      const storedIds = () =>
        database.connection.prepare("SELECT id FROM articles ORDER BY id").pluck().all();
      const originalIds = storedIds();
      expect(originalIds).toHaveLength(2);
      expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
      expect(storedIds()).toEqual(originalIds);
      expect(
        (await request(`/api/articles/${discarded.id}`, "GET", undefined, stranger.token)).status,
      ).toBe(200);
      if (action === "unsubscribe") {
        expect(
          (await request(`/api/feeds/${otherFeed.id}`, "DELETE", undefined, stranger.token)).status,
        ).toBe(204);
      } else {
        expect(database.auth.deleteAccount(stranger.user.id)).toBe(true);
      }
      expect(storedIds()).toEqual([kept.id]);
      expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(
        1,
      );
      expect((await request(`/api/articles/${discarded.id}`)).status).toBe(404);
      expect(await saved()).toMatchObject([
        { id: kept.id, feedContentHtml: `<p>${kept.title} in full.</p>` },
      ]);
      expect(database.articles.getSavedCount(reader.user.id)).toBe(1);
      expect(
        (await request(`/api/articles/${kept.id}/state`, "PATCH", { isSaved: false })).status,
      ).toBe(200);
      expect(storedIds()).toEqual([]);
      expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(
        0,
      );
    },
  );

  it.each(["cached", "refreshed"])(
    "restores the owner's saved read state on %s redelivery",
    async (delivery) => {
      const { database, reader, stranger, feed, articles, request, saved, parsed } =
        await savedReader();
      const readArticle = articles[0];
      const unreadArticle = articles[1];
      if (!readArticle || !unreadArticle) throw new Error("Articles were not delivered");
      expect(
        (await request(`/api/articles/${readArticle.id}/state`, "PATCH", { isRead: true })).status,
      ).toBe(200);
      const originalDates = database.connection
        .prepare(
          "SELECT article_id, saved_at FROM library_articles WHERE saved_at IS NOT NULL ORDER BY article_id",
        )
        .all();
      const savedStates = async () => (await saved()).map(({ id, isRead }) => ({ id, isRead }));
      const originalStates = await savedStates();
      // A paused subscriber retains a complete publisher response for cache delivery.
      const otherFeed = database.feeds.createFeed(stranger.user.id, {
        feedUrl: feed.feedUrl,
        paused: true,
      });
      expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
      expect(await savedStates()).toEqual(originalStates);
      const returnedFeed = database.feeds.createFeed(reader.user.id, {
        feedUrl: feed.feedUrl,
        paused: delivery === "refreshed",
      });
      if (delivery === "refreshed") {
        database.feeds.updateFeed(reader.user.id, returnedFeed.id, { paused: false });
        expect(
          completeFeedRefresh(database.feeds, returnedFeed.id, {
            httpStatus: 200,
            etag: null,
            parsed,
          }),
        ).toBe(true);
      }
      const detail = await request(`/api/articles/${readArticle.id}`);
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ feedId: returnedFeed.id, isRead: true });
      expect(await savedStates()).toEqual(originalStates);
      expect((await (await request("/api/bootstrap")).json()) as BootstrapData).toMatchObject({
        counts: { saved: 2, unread: 1, all: 2 },
      });
      expect(
        database.connection
          .prepare(
            "SELECT article_id, saved_at FROM library_articles WHERE saved_at IS NOT NULL ORDER BY article_id",
          )
          .all(),
      ).toEqual(originalDates);
      database.feeds.updateFeed(stranger.user.id, otherFeed.id, { paused: false });
      completeFeedRefresh(database.feeds, otherFeed.id, {
        httpStatus: 304,
        etag: null,
      });
      const otherDetail = await request(
        `/api/articles/${readArticle.id}`,
        "GET",
        undefined,
        stranger.token,
      );
      expect(otherDetail.status).toBe(200);
      expect(await otherDetail.json()).toMatchObject({
        feedId: otherFeed.id,
        isRead: false,
        isSaved: false,
      });
      expect(
        (await request(`/api/articles/${readArticle.id}/state`, "PATCH", { isRead: false })).status,
      ).toBe(200);
      expect((await request(`/api/feeds/${returnedFeed.id}`, "DELETE")).status).toBe(204);
      expect(await savedStates()).toEqual(
        originalStates.map((article) => ({ ...article, isRead: false })),
      );
    },
  );

  it.each(["hide", "keep"] as const)(
    "bypasses %s rules while ordinary queues still filter",
    async (action) => {
      const { request, saved, articles } = await savedReader();
      expect(await saved()).toHaveLength(2);
      const response = await request("/api/rules", "POST", {
        name: "Filter essays",
        action,
        conditions: [{ field: "title", pattern: "First essay" }],
        conditionOperator: "and",
      });
      expect(response.status).toBe(200);
      const ordinary = (await (await request("/api/articles?state=all")).json()) as ArticlePage;
      expect(ordinary.articles.map(({ title }) => title)).toEqual([
        action === "hide" ? "Second essay" : "First essay",
      ]);
      expect(
        (await (await request(`/api/articles/${articles[0]?.id}`)).json()) as Article,
      ).toMatchObject({ isSaved: true });
      expect(await saved()).toHaveLength(2);
      expect((await (await request("/api/bootstrap")).json()) as BootstrapData).toMatchObject({
        counts: { saved: 2, all: 1 },
      });
    },
  );

  it("keeps content and save ordering after hide and unsubscribe, then revokes access on unsave", async () => {
    const { database, reader, request, saved, articles, feed, stranger } = await savedReader();
    const before = await saved();
    const dates = () =>
      database.connection
        .prepare(
          "SELECT article_id, saved_at FROM library_articles WHERE saved_at IS NOT NULL AND user_id = ? ORDER BY article_id",
        )
        .all(reader.user.id);
    const originalDates = dates();
    const article = articles[0];
    if (!article) throw new Error("No article delivered");
    expect(database.extractions.requestExtraction(reader.user.id, article.id)).toBe(true);
    const job = database.extractions.claimExtraction(article.id);
    if (!job) throw new Error("Missing extraction request");
    database.extractions.completeExtraction(job, {
      contentHtml: "<p>The complete collected essay.</p>",
      contentSource: "article",
      imageUrl: null,
      status: "complete",
      error: null,
    });
    expect(
      (await request("/api/articles/mark-read", "POST", { articleIds: [article.id] })).status,
    ).toBe(200);
    expect(
      (
        await request("/api/rules", "POST", {
          name: "Hide essays",
          action: "hide",
          conditions: [{ field: "title", pattern: "essay" }],
          conditionOperator: "and",
        })
      ).status,
    ).toBe(200);
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    const after = await saved();
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    const detail = await request(`/api/articles/${article.id}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      feedId: null,
      feedTitle: "Collected essays",
      feedContentHtml: `<p>${article.title} in full.</p>`,
      contentHtml: "<p>The complete collected essay.</p>",
      isSaved: true,
      isRead: true,
    });
    expect(dates()).toEqual(originalDates);
    expect((await (await request("/api/bootstrap")).json()) as BootstrapData).toMatchObject({
      counts: { saved: 2, all: 0, unread: 0 },
      feeds: [],
    });
    expect(database.feeds.getRefreshCandidates([feed.id])).toEqual([]);
    const firstPage = (await (
      await request("/api/articles?state=saved&limit=1")
    ).json()) as ArticlePage;
    expect(firstPage.articles[0]?.id).toBe(before[0]?.id);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = (await (
      await request(`/api/articles?state=saved&limit=1&cursor=${firstPage.nextCursor}`)
    ).json()) as ArticlePage;
    expect(secondPage.articles[0]?.id).toBe(before[1]?.id);
    expect(secondPage.nextCursor).toBeNull();
    const anchored = (await (
      await request(`/api/articles?state=saved&limit=1&anchorId=${article.id}`)
    ).json()) as ArticlePage;
    expect(anchored.articles[0]?.id).toBe(article.id);
    expect(anchored.anchorIndex).toBe(0);
    expect(
      ((await (await request("/api/articles?state=saved&search=First")).json()) as ArticlePage)
        .articles,
    ).toHaveLength(1);
    expect(
      (
        await request(`/api/articles/${article.id}/state`, "PATCH", {
          isRead: false,
          isSaved: true,
        })
      ).status,
    ).toBe(200);
    const marked = await request("/api/articles/mark-read", "POST", { articleIds: [article.id] });
    expect(await marked.json()).toEqual({ updated: 1 });
    expect((await (await request(`/api/articles/${article.id}`)).json()) as Article).toMatchObject({
      isRead: true,
    });
    expect(dates()).toEqual(originalDates);
    expect(
      (await request(`/api/articles/${article.id}`, "GET", undefined, stranger.token)).status,
    ).toBe(404);
    expect(
      (await request(`/api/articles/${article.id}/extract`, "POST", {}, stranger.token)).status,
    ).toBe(404);
    expect(database.ai.getArticleForAi(reader.user.id, article.id)).not.toBeNull();
    expect(database.ai.getArticleForAi(stranger.user.id, article.id)).toBeNull();
    expect(database.extractions.requestExtraction(stranger.user.id, article.id)).toBe(false);
    expect(
      (
        await request(
          `/api/articles/${article.id}/state`,
          "PATCH",
          { isSaved: true },
          stranger.token,
        )
      ).status,
    ).toBe(404);
    const unsaved = await request(`/api/articles/${article.id}/state`, "PATCH", {
      isSaved: false,
    });
    expect(unsaved.status).toBe(200);
    expect(await unsaved.json()).toMatchObject({ isSaved: false });
    expect(await saved()).toHaveLength(1);
    expect((await request(`/api/articles/${article.id}`)).status).toBe(404);
    expect(database.ai.getArticleForAi(reader.user.id, article.id)).toBeNull();
    for (const remaining of await saved()) {
      expect(
        (await request(`/api/articles/${remaining.id}/state`, "PATCH", { isSaved: false })).status,
      ).toBe(200);
    }
    expect(await saved()).toHaveLength(0);
    expect(database.connection.prepare("SELECT COUNT(*) FROM articles").pluck().get()).toBe(0);
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(0);
  });

  it("marks a large subscription read without losing its saved collection", async () => {
    const { database, reader, feed, request, saved } = await savedReader();
    const sourceId = database.feeds.sourceIdForFeed(feed.id);
    database.connection
      .prepare(`
      WITH RECURSIVE entries(id) AS (
        SELECT 1 UNION ALL SELECT id + 1 FROM entries WHERE id < 33000
      )
      INSERT INTO articles (source_id, external_id, title, discovered_at)
        SELECT ?, CAST(id AS TEXT), 'Story ' || id, '2026-10-01' FROM entries
    `)
      .run(sourceId);
    database.connection
      .prepare(`
      INSERT OR IGNORE INTO library_articles (user_id, article_id)
        SELECT ?, id FROM articles WHERE source_id = ?
    `)
      .run(reader.user.id, sourceId);
    database.connection
      .prepare(`
      INSERT OR IGNORE INTO feed_articles (user_id,feed_id, article_id, delivered_at)
        SELECT ?, ?, id, '2026-10-01' FROM articles WHERE source_id = ?
    `)
      .run(reader.user.id, feed.id, sourceId);
    database.connection
      .prepare("UPDATE articles SET discovered_at = '2026-10-01' WHERE source_id = ?")
      .run(sourceId);
    const filters = { state: "unread", feedId: feed.id };
    const preview = await request("/api/articles/mark-read/preview", "POST", {
      ...filters,
      olderThanDays: 1,
    });
    expect(preview.status).toBe(200);
    const { count, olderThan } = await preview.json();
    expect(count).toBe(33002);
    const response = await request("/api/articles/mark-read", "POST", {
      ...filters,
      olderThan,
      confirmedCount: count,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updated: 33002 });
    expect((await saved()).map(({ isRead }) => isRead)).toEqual([true, true]);
    expect(database.bootstrap.getBootstrap(reader.user.id).counts.unread).toBe(0);
  });

  it("leaves the saved articles unread if an additional article matches after preview", async () => {
    const { articles, database, feed, request, saved } = await savedReader();
    const [first, second] = articles;
    if (!first || !second) throw new Error("Articles were not delivered");
    database.connection
      .prepare("UPDATE articles SET discovered_at = '2000-01-01T00:00:00.000Z'")
      .run();
    const change = (id: number, state: { isSaved?: boolean; isRead?: boolean }) =>
      request(`/api/articles/${id}/state`, "PATCH", state);
    expect((await change(second.id, { isSaved: false })).status).toBe(200);
    const readPreview = await request("/api/articles/mark-read/preview", "POST", {
      state: "read",
      olderThanDays: 1,
    });
    expect(readPreview.status).toBe(200);
    expect(await readPreview.json()).toMatchObject({ count: 0 });
    const filters = { state: "saved" };
    const preview = await request("/api/articles/mark-read/preview", "POST", {
      ...filters,
      olderThanDays: 1,
    });
    expect(preview.status).toBe(200);
    const { count, olderThan } = await preview.json();
    expect(count).toBe(1);

    expect((await change(second.id, { isSaved: true })).status).toBe(200);
    const payload = { ...filters, olderThan, confirmedCount: count };
    const response = await request("/api/articles/mark-read", "POST", payload);
    expect({ status: response.status, read: (await saved()).map(({ isRead }) => isRead) }).toEqual({
      status: 409,
      read: [false, false],
    });
    expect((await change(second.id, { isSaved: false })).status).toBe(200);
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    const updated = await request("/api/articles/mark-read", "POST", payload);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ updated: 1 });
    expect(await saved()).toMatchObject([{ id: first.id, feedId: null, isRead: true }]);
  });

  it("preserves retained content and save dates when the database is reopened", async () => {
    const directory = await mkdtemp(join(tmpdir(), "feedfold-saved-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, "reader.db");
    const { database, reader, feed, saved, request } = await savedReader(path);
    const before = await saved();
    const dates = database.connection
      .prepare("SELECT article_id, saved_at FROM library_articles WHERE saved_at IS NOT NULL")
      .all();
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    const reopened = new AppDatabase(path);
    cleanups.push(() => reopened.close());
    expect(
      reopened.articles.listArticlePage(reader.user.id, { state: "saved", includeContent: true })
        .articles,
    ).toEqual(before.map((article) => ({ ...article, feedId: null, folderId: null })));
    expect(
      reopened.connection
        .prepare("SELECT article_id, saved_at FROM library_articles WHERE saved_at IS NOT NULL")
        .all(),
    ).toEqual(dates);
  });

  it("keeps each account's collection independent and releases content after the last owner is removed", async () => {
    const { database, reader, stranger, request, articles, feed } = await savedReader();
    const article = articles[0];
    if (!article) throw new Error("No article delivered");
    const otherFeed = database.feeds.createFeed(stranger.user.id, {
      title: "Other label",
      feedUrl: feed.feedUrl,
    });
    expect(
      (
        await request(
          `/api/articles/${article.id}/state`,
          "PATCH",
          { isSaved: true },
          stranger.token,
        )
      ).status,
    ).toBe(200);
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    expect(
      (await request(`/api/feeds/${otherFeed.id}`, "DELETE", undefined, stranger.token)).status,
    ).toBe(204);
    expect(database.auth.deleteAccount(reader.user.id)).toBe(true);
    expect(database.articles.getSavedCount(reader.user.id)).toBe(0);
    expect((await request(`/api/articles/${article.id}`)).status).toBe(401);
    const detail = await request(`/api/articles/${article.id}`, "GET", undefined, stranger.token);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ feedTitle: "Other label", isSaved: true });
    expect(database.auth.deleteAccount(stranger.user.id)).toBe(true);
    expect(
      database.connection
        .prepare("SELECT COUNT(*) FROM library_articles WHERE saved_at IS NOT NULL")
        .pluck()
        .get(),
    ).toBe(0);
    expect(database.connection.prepare("SELECT COUNT(*) FROM articles").pluck().get()).toBe(0);
    expect(database.connection.prepare("SELECT COUNT(*) FROM feed_sources").pluck().get()).toBe(0);
  });

  it("reconnects an existing save at capacity and admits the rest on an unchanged response after space is freed", async () => {
    const { database, reader, stranger, feed, articles, request, parsed } = await savedReader(
      ":memory:",
      serverPolicy({ articlesPerAccount: 2 }),
    );
    const [kept, removed] = articles;
    const sample = parsed.articles[0];
    if (!kept || !removed || !sample) throw new Error("Missing stories");
    const shared = database.feeds.createFeed(stranger.user.id, { feedUrl: feed.feedUrl });
    database.feeds.deleteFeed(reader.user.id, feed.id);
    // The full account owns both old essays. The publisher now lists only
    // one of them, plus a third item which neither account has room for.
    completeFeedRefresh(database.feeds, shared.id, {
      httpStatus: 200,
      etag: '"v2"',
      parsed: {
        ...parsed,
        articles: [
          { ...sample, externalId: kept.title, title: kept.title },
          { ...sample, externalId: "new", title: "New essay" },
        ],
      },
    });
    const returned = database.feeds.createFeed(reader.user.id, { feedUrl: feed.feedUrl });
    expect(returned).toMatchObject({
      totalCount: 1,
      deliveryError: expect.stringContaining("article limit"),
    });
    expect(database.articles.getArticle(reader.user.id, kept.id)).toMatchObject({
      feedId: returned.id,
      isSaved: true,
    });
    expect(database.articles.getArticle(reader.user.id, removed.id)).toMatchObject({
      feedId: null,
      isSaved: true,
    });
    expect(
      (await request(`/api/articles/${removed.id}/state`, "PATCH", { isSaved: false })).status,
    ).toBe(200);
    completeFeedRefresh(database.feeds, shared.id, {
      httpStatus: 304,
      etag: null,
    });
    expect(database.feeds.getFeed(reader.user.id, returned.id)).toMatchObject({
      totalCount: 2,
      deliveryError: null,
    });
    expect(database.feeds.getFeed(stranger.user.id, shared.id)?.deliveryError).toContain(
      "article limit",
    );
    expect(
      database.articles.listArticlePage(reader.user.id, { state: "all", search: "New essay" })
        .articles,
    ).toHaveLength(1);
    expect(
      database.articles.listArticlePage(stranger.user.id, { state: "all", search: "New essay" })
        .articles,
    ).toHaveLength(0);
  });

  it("continues counting retained saves toward the account's storage limit", async () => {
    const { database, reader, feed, request, articles, deliverAnotherArticle } = await savedReader(
      ":memory:",
      serverPolicy({ articlesPerAccount: 2 }),
    );
    const extra = database.feeds.createFeed(reader.user.id, {
      feedUrl: "https://example.test/extra",
    });
    expect(deliverAnotherArticle(extra.id)?.deliveryError).toContain("article limit");
    expect((await request(`/api/feeds/${feed.id}`, "DELETE")).status).toBe(204);
    expect(deliverAnotherArticle(extra.id)?.deliveryError).toContain("article limit");
    const [saved] = articles;
    if (!saved) throw new Error("Missing saved article");
    expect(
      (await request(`/api/articles/${saved.id}/state`, "PATCH", { isSaved: false })).status,
    ).toBe(200);
    expect(deliverAnotherArticle(extra.id)).toMatchObject({ totalCount: 1, deliveryError: null });
  });
});
