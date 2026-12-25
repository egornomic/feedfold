import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InjectOptions } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { SnapshotExpired } from "../../src/shared/article-page.js";
import type { ArticlePage, Folder } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("continuing a reading list", () => {
  it("uses the current library and fills gaps without reordering the remaining results", () => {
    const db = new AppDatabase(":memory:");
    cleanups.push(() => db.close());
    const sample = seedReaderBacklog(db, "Column", 8);
    const filter = { feedId: sample.feed.id, state: "unread", search: "Column", limit: 2 } as const;
    const original = db.articles.listArticlePage(1, { ...filter, limit: 8 }).articles;
    const { nextCursor } = db.articles.listArticlePage(1, filter);
    const read = original[2],
      saved = original[5];
    const renamed = sample.articles[3],
      revised = sample.articles[5];
    if (!read || !saved || !renamed || !revised || !nextCursor) throw new Error("Missing stories");

    db.articles.updateArticleState(1, read.id, { isRead: true });
    db.articles.updateArticleState(1, saved.id, { isSaved: true });
    db.feeds.updateFeed(1, sample.feed.id, { paused: false, sortDirection: "oldest" });
    db.feeds.completeSourceRefresh(sample.sourceId, {
      ...sample.refresh,
      parsed: {
        title: sample.feed.title,
        siteUrl: null,
        articles: [
          { ...renamed, title: "Different subject" },
          { ...revised, title: "Revised column", feedContentHtml: "<p>New body</p>" },
          {
            ...revised,
            url: null,
            externalId: "new",
            title: "Column delivery",
            publishedAt: "2030-01-02T00:00:00.000Z",
          },
        ],
      },
    });
    db.rules.createRule(1, {
      name: "Skip fourth",
      action: "hide",
      conditions: [{ field: "title", pattern: "Column 0004" }],
      conditionOperator: "and",
    });
    const page = db.articles.listArticlePage(1, { cursor: nextCursor });
    expect(page.articles.map((item) => item.title)).toEqual(["Revised column", "Column 0006"]);
    expect(page.articles[0]).toMatchObject({
      id: saved.id,
      feedContentHtml: null,
      isSaved: true,
    });
    expect(db.articles.getArticle(1, saved.id)?.feedContentHtml).toBe("<p>New body</p>");
    expect(
      db.articles.listArticlePage(1, { ...filter, limit: 10 }).articles.map((item) => item.title),
    ).toEqual([
      "Column 0007",
      "Column 0006",
      "Revised column",
      "Column 0001",
      "Column 0000",
      "Column delivery",
    ]);
    if (!page.nextCursor) throw new Error("Missing last page");
    db.feeds.deleteFeed(1, sample.feed.id);
    expect(db.articles.listArticlePage(1, { cursor: page.nextCursor })).toMatchObject({
      articles: [],
      nextCursor: null,
    });
    expect(db.articles.listArticlePage(1, { state: "saved" }).articles).toMatchObject([
      { id: saved.id, feedId: null },
    ]);
  });

  it("limits a continuation to its account and original filters", async () => {
    const db = new AppDatabase(":memory:");
    const auth = new AuthService(db.auth, 20, { maxAccounts: 2 });
    const reader = await auth.register("reader", "reader-password");
    const visitor = await auth.register("visitor", "reader-password");
    if (!reader || !visitor) throw new Error("Missing accounts");
    const { app, close } = await createTestApp(db, auth);
    cleanups.push(() => db.close(), close);
    const { feed, articles, refresh } = seedReaderBacklog(db, "Account library", 3);
    const other = db.feeds.createFeed(visitor.user.id, {
      feedUrl: "https://example.test/other.xml",
    });
    completeFeedRefresh(db.feeds, other.id, {
      ...refresh,
      parsed: {
        title: other.title,
        siteUrl: null,
        articles: articles.map((item) => ({ ...item, url: null })),
      },
    });
    const get = (url: string, token = reader.token) =>
      app.inject({ method: "GET", url, headers: { cookie: `feedfold_session=${token}` } });
    const first = (await get(`/api/articles?feedId=${feed.id}&limit=1`)).json<ArticlePage>();
    const url = `/api/articles?cursor=${first.nextCursor}`;
    expect((await get(url, visitor.token)).statusCode).toBe(410);
    expect((await get(`${url}&state=saved`)).statusCode).toBe(400);
    expect((await get(url)).json<ArticlePage>().articles[0]?.title).toBe("Account library 0001");

    const read = first.articles[0];
    if (!read || !first.snapshotId) throw new Error("Missing first story");
    db.articles.updateArticleState(reader.user.id, read.id, { isRead: true });
    const recheck = `/api/articles?limit=1&previousSnapshot=${first.snapshotId}`;
    expect((await get(recheck)).json<ArticlePage>().removedIds).toEqual([read.id]);
    const unrelated = (await get(recheck, visitor.token)).json<ArticlePage>();
    expect(unrelated.nextCursor).toBeTruthy();
    expect(unrelated.removedIds).toBeUndefined();
  });

  it("keeps a reader's place while expiring idle lists", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    cleanups.push(() => {
      vi.useRealTimers();
    });
    const db = new AppDatabase(":memory:");
    cleanups.push(() => db.close());
    seedReaderBacklog(db, "Short stories", 6);
    const open = () => db.articles.listArticlePage(1, { state: "all", limit: 1 }).nextCursor;
    const active = open(),
      idle = open();
    if (!active || !idle) throw new Error("Missing continuations");
    vi.setSystemTime(Date.now() + 3600000);
    const next = db.articles.listArticlePage(1, { cursor: active }).nextCursor;
    if (!next) throw new Error("Missing continuation");
    vi.setSystemTime(Date.now() + 3600000);
    expect(() => db.articles.listArticlePage(1, { cursor: idle })).toThrow(SnapshotExpired);
    expect(db.articles.listArticlePage(1, { cursor: next }).articles[0]?.title).toBe(
      "Short stories 0002",
    );
  });
});

describe("grouped articles", () => {
  it("uses the regular feed order after showing a read article linked from Unread", () => {
    const db = new AppDatabase(":memory:");
    cleanups.push(() => db.close());
    const folder = db.folders.createFolder(1, { name: "News" });
    for (const [index, title] of ["Linked", "Sibling", "Other"].entries()) {
      const { feed, sourceId } = seedReaderBacklog(db, title, 1);
      if (index < 2) db.feeds.updateFeed(1, feed.id, { folderId: folder.id });
      db.connection
        .prepare("UPDATE articles SET published_at = ? WHERE source_id = ?")
        .run(new Date(Date.UTC(2026, 1, 1, 0, 0, -index)).toISOString(), sourceId);
    }
    const query = { groupBy: "feed", state: "unread", limit: 1 } as const;
    const target = db.articles.listArticlePage(1, query).articles[0];
    if (!target) throw new Error("Missing linked story");
    db.articles.updateArticleState(1, target.id, { isRead: true });
    const first = db.articles.listArticlePage(1, { ...query, anchorId: target.id });
    expect(first.articles[0]?.title).toBe("Linked 0000");
    if (!first.nextCursor) throw new Error("Missing second page");
    expect(db.articles.listArticlePage(1, { cursor: first.nextCursor }).articles[0]?.title).toBe(
      "Sibling 0000",
    );
  });

  it("uses each feed's direction for its first matching pair and keeps the full feed accessible", async () => {
    const db = new AppDatabase(":memory:");
    const auth = new AuthService(db.auth);
    const reader = await auth.register("reader", "reader-password");
    if (!reader) throw new Error("Missing reader");
    const { app, close } = await createTestApp(db, auth);
    cleanups.push(() => db.close(), close);
    const id = reader.user.id;
    const { feed: busy } = seedReaderBacklog(db, "Busy", 135);
    const { feed: quiet } = seedReaderBacklog(db, "Quiet", 3);
    db.connection
      .prepare("UPDATE articles SET published_at = '2025-01-01T00:00:00.000Z' WHERE source_id = ?")
      .run(db.feeds.sourceIdForFeed(quiet.id));
    db.feeds.updateFeed(id, busy.id, { sortDirection: "oldest" });
    const response = await app.inject({
      method: "GET",
      url: "/api/articles?state=all&groupBy=feed&limit=100",
      headers: { cookie: `feedfold_session=${reader.token}` },
    });
    expect(response.statusCode).toBe(200);
    const page = response.json<ArticlePage>();
    expect(page.articles.map((item) => item.feedId)).toEqual([
      busy.id,
      busy.id,
      quiet.id,
      quiet.id,
    ]);
    expect(page.articles.slice(0, 2).map((item) => item.title)).toEqual(["Busy 0134", "Busy 0133"]);
    expect(page.nextCursor).toBeNull();
    const query = { groupBy: "feed", state: "all" } as const;
    const single = db.articles.listArticlePage(id, { ...query, feedId: busy.id });
    expect(single.articles).toHaveLength(135);
    expect(single.articles[0]?.title).toBe("Busy 0134");
    const search = db.articles.listArticlePage(id, { ...query, search: "Busy 011" });
    expect(search.articles.map((item) => item.title)).toEqual(["Busy 0119", "Busy 0118"]);
  });

  it("continues a split pair without repeating a feed when the previous page is read", async () => {
    const db = new AppDatabase(":memory:");
    cleanups.push(() => db.close());
    const reader = await new AuthService(db.auth).register("reader", "reader-password");
    if (!reader) throw new Error("Missing reader");
    const id = reader.user.id;
    for (const name of ["A", "B", "C", "D"]) seedReaderBacklog(db, name, 5);
    const query = { groupBy: "feed", state: "unread" } as const;
    const initial = db.articles.listArticlePage(id, query);
    const expected = initial.articles.map((article) => article.id);
    expect(expected).toHaveLength(8);
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const { articles, nextCursor } = db.articles.listArticlePage(
        id,
        cursor ? { cursor } : { ...query, limit: 3 },
      );
      for (const article of articles) {
        seen.push(article.id);
        db.articles.updateArticleState(id, article.id, { isRead: true });
      }
      cursor = nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(expected);
  });
});

describe("folder article sorting", () => {
  it.each(["feed", "grouped"])(
    "pages long posts without splitting or skipping articles in a %s list",
    async (view) => {
      const db = new AppDatabase(":memory:");
      cleanups.push(() => db.close());
      const account = await new AuthService(db.auth).register("reader", "reader-password");
      if (!account) throw new Error("Missing reader");
      const {
        user: { id },
      } = account;
      const { feed } = seedReaderBacklog(db, "Newsletters", 4);
      if (view === "grouped") seedReaderBacklog(db, "Reports", 2);
      const post = `<p>${"Reading ".repeat(12000)}</p>`;
      db.connection.prepare("UPDATE articles SET feed_content_html = ?").run(post);
      const query = {
        ...(view === "grouped" ? { groupBy: "feed" as const } : { feedId: feed.id }),
        state: "all",
        limit: 4,
      } as const;
      const list = db.articles.listArticlePage(id, query);
      expect(list.articles).toHaveLength(4);
      expect(list.articles.every((article) => article.feedContentHtml === null)).toBe(true);
      const first = db.articles.listArticlePage(id, { ...query, limit: 2 });
      if (!first.nextCursor) throw new Error("Missing continuation");
      const next = db.articles.listArticlePage(id, { cursor: first.nextCursor });
      expect(next.nextCursor).toBeNull();
      expect([...first.articles, ...next.articles].map((a) => a.id)).toEqual(
        list.articles.map((a) => a.id),
      );
      const [target] = next.articles;
      if (!target) throw new Error("Missing linked article");
      const linked = db.articles.listArticlePage(id, { ...query, anchorId: target.id });
      expect(linked.articles).toHaveLength(4);
      expect(linked.anchorIndex).toBe(2);
      expect(db.articles.getArticle(id, target.id)?.feedContentHtml).toBe(post);
    },
  );

  const modes = ["chronological", "balanced"] as const;
  it.each(modes)("pages through 300 folders over HTTP in %s order", async (ordering) => {
    const database = new AppDatabase(":memory:");
    const auth = new AuthService(database.auth);
    const reader = await auth.register("reader", "reader-password");
    if (!reader) throw new Error("Could not register the reader");
    const { app, close } = await createTestApp(database, auth);
    cleanups.push(() => database.close(), close);
    database.settings.updateSettings(reader.user.id, { ordering });
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    for (let i = 0; i < 300; i++) {
      const folder = database.folders.createFolder(reader.user.id, { name: `Folder ${i}` });
      const feed = database.feeds.createFeed(reader.user.id, {
        folderId: folder.id,
        feedUrl: `https://example.test/${i}`,
      });
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: feed.title,
          siteUrl: null,
          articles: ["first", "second"].map((externalId) => ({
            title: `${i} ${externalId}`,
            externalId,
            url: null,
            author: null,
            publishedAt: null,
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          })),
        },
      });
    }
    const seen = new Set<number>();
    const lengths = new Set<number>();
    let cursor: string | null = null;
    for (let i = 0; i < 6; i++) {
      const response = await fetch(
        `${origin}/api/articles?${cursor ? `cursor=${cursor}` : "limit=100"}`,
        {
          headers: { cookie: `feedfold_session=${reader.token}` },
        },
      );
      expect(response.status).toBe(200);
      const page: ArticlePage = await response.json();
      expect(page.articles).toHaveLength(100);
      for (const article of page.articles) seen.add(article.id);
      cursor = page.nextCursor;
      if (cursor) lengths.add(cursor.length);
    }
    expect(seen.size).toBe(600);
    expect(lengths.size).toBe(1);
    expect(Math.max(...lengths)).toBeLessThan(64);
    expect(cursor).toBeNull();
  });

  it("balances feeds inside each folder and retains the next turn after marking a page read", async () => {
    const db = new AppDatabase(":memory:");
    cleanups.push(() => db.close());
    const account = await new AuthService(db.auth).register("reader", "reader-password");
    if (!account) throw new Error("Missing reader");
    const user = account.user.id;
    const parent = db.folders.createFolder(user, { name: "Reading" });
    const child = db.folders.createFolder(user, { name: "Blogs", parentId: parent.id });
    const add = (name: string, folderId: number | null, hoursAgo: number[]) => {
      const feed = db.feeds.createFeed(user, { folderId, feedUrl: `https://example.test/${name}` });
      completeFeedRefresh(db.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: name,
          siteUrl: null,
          articles: hoursAgo.map((hours, index) => ({
            externalId: String(index),
            title: name + index,
            url: null,
            author: null,
            publishedAt: new Date(Date.UTC(2025, 0, 1) - hours * 3600000).toISOString(),
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          })),
        },
      });
      return feed.id;
    };
    const busy = add("Busy", child.id, [0, 1, 2]);
    add("Weekly", child.id, [18, 186]);
    add("Other", null, [3, 4, 5]);
    const titles = (page: ArticlePage) => page.articles.map((article) => article.title);
    const blogs = () =>
      titles(db.articles.listArticlePage(user, { state: "all", folderId: parent.id }));
    const grouped = (folderId?: number) =>
      titles(
        db.articles.listArticlePage(user, {
          state: "all",
          groupBy: "feed",
          ...(folderId ? { folderId } : {}),
        }),
      );
    db.settings.updateSettings(user, { ordering: "chronological" });
    expect(blogs()).toEqual(["Busy0", "Busy1", "Busy2", "Weekly0", "Weekly1"]);
    expect(grouped(parent.id)).toEqual(["Busy0", "Busy1", "Weekly0", "Weekly1"]);
    db.settings.updateSettings(user, { ordering: "balanced" });
    // A weekly post from 18 hours ago wins its round. Last week's post does not.
    expect(blogs()).toEqual(["Weekly0", "Busy0", "Busy1", "Weekly1", "Busy2"]);
    expect(grouped()).toEqual(["Weekly0", "Weekly1", "Other0", "Other1", "Busy0", "Busy1"]);
    const all = db.articles.listArticlePage(user, { state: "unread" });
    expect(titles(all)).toEqual([
      "Weekly0",
      "Other0",
      "Busy0",
      "Other1",
      "Busy1",
      "Other2",
      "Weekly1",
      "Busy2",
    ]);
    const anchorId = all.articles[4]?.id;
    if (!anchorId) throw new Error("Missing anchor");
    const anchored = db.articles.listArticlePage(user, { state: "all", limit: 3, anchorId });
    expect(titles(anchored)).toEqual(titles(all).slice(3, 6));
    expect(anchored.anchorIndex).toBe(1);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = db.articles.listArticlePage(
        user,
        cursor ? { cursor } : { state: "unread", limit: 1 },
      );
      seen.push(...titles(page));
      for (const article of page.articles)
        db.articles.updateArticleState(user, article.id, { isRead: true });
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(titles(all));

    db.settings.updateSettings(user, { ordering: "chronological", sortDirection: "oldest" });
    expect(blogs()).toEqual(["Weekly1", "Weekly0", "Busy2", "Busy1", "Busy0"]);
    expect(grouped(parent.id)).toEqual(["Weekly1", "Weekly0", "Busy2", "Busy1"]);
    db.folders.updateFolder(user, parent.id, { ordering: "balanced", sortDirection: "newest" });
    db.feeds.updateFeed(user, busy, { sortDirection: "oldest" });
    expect(blogs()).toEqual(["Weekly0", "Busy2", "Busy1", "Weekly1", "Busy0"]);
    expect(grouped(parent.id)).toEqual(["Weekly0", "Weekly1", "Busy2", "Busy1"]);
    expect(
      titles(db.articles.listArticlePage(user, { state: "all" })).filter((title) =>
        title.startsWith("Busy"),
      ),
    ).toEqual(["Busy2", "Busy1", "Busy0"]);
    db.folders.updateFolder(user, child.id, { ordering: "chronological" });
    db.feeds.updateFeed(user, busy, { sortDirection: null });
    expect(blogs()).toEqual(["Busy0", "Busy1", "Busy2", "Weekly0", "Weekly1"]);
    db.folders.updateFolder(user, child.id, { ordering: null });
    expect(blogs()).toEqual(["Weekly0", "Busy0", "Busy1", "Weekly1", "Busy2"]);
  });

  it("applies each folder order to its feeds and fairly merges aggregate pages", async () => {
    const directory = await mkdtemp(join(tmpdir(), "feedfold-sorting-test-"));
    const database = new AppDatabase(join(directory, "feedfold.db"));
    const authService = new AuthService(database.auth);
    const { app, close } = await createTestApp(database, authService);
    cleanups.push(
      () => rm(directory, { recursive: true, force: true }),
      () => database.close(),
      close,
    );

    const registration = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "reader", password: "reader-password" },
    });
    const setCookie = registration.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0];
    expect(registration.statusCode).toBe(201);
    expect(database.settings.getSettings(1).ordering).toBe("balanced");
    expect(cookie).toBeTruthy();
    const request = (options: InjectOptions) =>
      app.inject({ ...options, headers: { ...options.headers, cookie } });

    const newestFolderResponse = await request({
      method: "POST",
      url: "/api/folders",
      payload: { name: "Newsletters", parentId: null },
    });
    const oldestFolderResponse = await request({
      method: "POST",
      url: "/api/folders",
      payload: { name: "Social", parentId: null },
    });
    const newestFolder = newestFolderResponse.json<Folder>();
    const oldestFolder = oldestFolderResponse.json<Folder>();
    expect(newestFolder.sortDirection).toBeNull();
    expect(oldestFolder.sortDirection).toBeNull();

    const updatedFolderResponse = await request({
      method: "PATCH",
      url: `/api/folders/${oldestFolder.id}`,
      payload: { sortDirection: "oldest" },
    });
    expect(updatedFolderResponse.statusCode).toBe(200);
    expect(updatedFolderResponse.json<Folder>().sortDirection).toBe("oldest");
    expect(
      (
        await request({
          method: "PATCH",
          url: `/api/folders/${oldestFolder.id}`,
          payload: { sortDirection: "sideways" },
        })
      ).statusCode,
    ).toBe(400);

    const createFeed = async (title: string, folderId: number) => {
      const response = await request({
        method: "POST",
        url: "/api/feeds",
        payload: {
          sourceKind: "published",
          title,
          feedUrl: `https://example.test/${title.toLowerCase()}`,
          folderId,
        },
      });
      expect(response.statusCode).toBe(200);
      return response.json<{ id: number }>();
    };
    const newestFeed = await createFeed("News", newestFolder.id);
    const oldestFeed = await createFeed("Social", oldestFolder.id);

    const storeArticles = (
      feedId: number,
      title: string,
      articles: Array<{ externalId: string; title: string; publishedAt: string }>,
    ) =>
      completeFeedRefresh(database.feeds, feedId, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title,
          siteUrl: null,
          articles: articles.map((article) => ({
            ...article,
            url: null,
            author: null,
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          })),
        },
      });
    storeArticles(newestFeed.id, "News", [
      {
        externalId: "news-older",
        title: "News older",
        publishedAt: "2026-07-20T08:00:00.000Z",
      },
      {
        externalId: "news-newer",
        title: "News newer",
        publishedAt: "2026-07-20T12:00:00.000Z",
      },
    ]);
    storeArticles(oldestFeed.id, "Social", [
      {
        externalId: "social-older",
        title: "Social older",
        publishedAt: "2026-07-20T09:00:00.000Z",
      },
      {
        externalId: "social-newer",
        title: "Social newer",
        publishedAt: "2026-07-20T11:00:00.000Z",
      },
    ]);

    const articleTitles = async (url: string) =>
      (await request({ method: "GET", url }))
        .json<ArticlePage>()
        .articles.map(({ title }) => title);
    expect(await articleTitles(`/api/articles?state=unread&feedId=${newestFeed.id}`)).toEqual([
      "News newer",
      "News older",
    ]);
    expect(await articleTitles(`/api/articles?state=unread&feedId=${oldestFeed.id}`)).toEqual([
      "Social older",
      "Social newer",
    ]);
    expect(await articleTitles(`/api/articles?state=unread&folderId=${oldestFolder.id}`)).toEqual([
      "Social older",
      "Social newer",
    ]);
    expect(await articleTitles("/api/articles?state=all")).toEqual([
      "News newer",
      "Social older",
      "Social newer",
      "News older",
    ]);

    const allArticles = (
      await request({ method: "GET", url: "/api/articles?state=all" })
    ).json<ArticlePage>();
    for (const title of ["News newer", "Social older", "News older"]) {
      const articleId = allArticles.articles.find((article) => article.title === title)?.id;
      if (!articleId) throw new Error(`${title} was not stored`);
      const response = await request({
        method: "PATCH",
        url: `/api/articles/${articleId}/state`,
        payload: { isSaved: true },
      });
      expect(response.statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(await articleTitles("/api/articles?state=saved")).toEqual([
      "News older",
      "Social older",
      "News newer",
    ]);
    const firstSavedPage = (
      await request({ method: "GET", url: "/api/articles?state=saved&limit=2" })
    ).json<ArticlePage>();
    expect(firstSavedPage.articles.map(({ title }) => title)).toEqual([
      "News older",
      "Social older",
    ]);
    expect(firstSavedPage.nextCursor).not.toBeNull();
    const secondSavedPage = (
      await request({
        method: "GET",
        url: `/api/articles?cursor=${firstSavedPage.nextCursor}`,
      })
    ).json<ArticlePage>();
    expect(secondSavedPage.articles.map(({ title }) => title)).toEqual(["News newer"]);
    expect(secondSavedPage.nextCursor).toBeNull();

    const anchorId = allArticles.articles.find((article) => article.title === "Social newer")?.id;
    if (!anchorId) throw new Error("Anchor article was not stored");
    const anchoredPage = (
      await request({
        method: "GET",
        url: `/api/articles?state=all&limit=3&anchorId=${anchorId}`,
      })
    ).json<ArticlePage>();
    expect(anchoredPage.articles.map(({ title }) => title)).toEqual([
      "Social older",
      "Social newer",
      "News older",
    ]);
    expect(anchoredPage.anchorIndex).toBe(1);

    const setFeedOrder = async (sortDirection: "newest" | null) => {
      const response = await request({
        method: "PATCH",
        url: `/api/feeds/${oldestFeed.id}`,
        payload: { sortDirection },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ sortDirection });
    };
    await setFeedOrder("newest");
    expect(await articleTitles("/api/articles?state=all")).toEqual([
      "News newer",
      "Social newer",
      "Social older",
      "News older",
    ]);
    expect(await articleTitles("/api/articles?state=saved")).toEqual([
      "News older",
      "Social older",
      "News newer",
    ]);
    await setFeedOrder(null);

    const firstPageResponse = await request({
      method: "GET",
      url: "/api/articles?state=unread&limit=2",
    });
    const firstPage = firstPageResponse.json<ArticlePage>();
    expect(firstPage.articles.map(({ title }) => title)).toEqual(["News newer", "Social older"]);
    expect(firstPage.nextCursor).not.toBeNull();
    const invalidCursor = await request({
      method: "GET",
      url: "/api/articles?cursor=not-a-cursor",
    });
    expect(invalidCursor.statusCode).toBe(400);
    expect(invalidCursor.json()).toEqual({
      error: "This article page has expired. Reload the list.",
    });
    expect(
      (
        await request({
          method: "POST",
          url: "/api/articles/mark-read",
          payload: { articleIds: firstPage.articles.map(({ id }) => id) },
        })
      ).json(),
    ).toEqual({ updated: 2 });
    const secondPage = (
      await request({
        method: "GET",
        url: `/api/articles?cursor=${firstPage.nextCursor}`,
      })
    ).json<ArticlePage>();
    expect(secondPage.articles.map(({ title }) => title)).toEqual(["Social newer", "News older"]);
    expect(secondPage.nextCursor).toBeNull();
  });
});
