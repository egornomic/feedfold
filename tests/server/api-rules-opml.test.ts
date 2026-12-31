import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { ExtractionQueue } from "../../src/server/features/extraction/queue.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import {
  DEFAULT_ARTICLE_SUMMARY_PROMPT,
  DEFAULT_ARTICLE_TRANSLATION_PROMPT,
  DEFAULT_CUSTOM_PROMPTS,
} from "../../src/shared/ai-prompts.js";
import type { Article, BootstrapData, ImportResult, Rule } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { completeFeedRefresh } from "../helpers/feeds.js";

const cleanups: Array<() => Promise<void> | void> = [];
const TEST_ACCOUNTS = [
  { username: "reader", password: "reader-password" },
  { username: "partner", password: "partner-password" },
] as const;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

describe("live API, OPML, and filtering rules", () => {
  it.each(["create", "update"] as const)(
    "rolls back a failed rule %s and commits its article changes on retry",
    async (operation) => {
      const directory = await mkdtemp(join(tmpdir(), "feedfold-rule-save-test-"));
      cleanups.push(() => rm(directory, { recursive: true, force: true }));
      const database = new AppDatabase(join(directory, "feedfold.db"));
      cleanups.push(() => database.close());
      const auth = new AuthService(database.auth);
      const session = await auth.register("rule-reader", "reader-password");
      if (!session) throw new Error("Account was not created");
      const server = await createTestApp(database, auth);
      cleanups.push(() => server.close());
      const origin = await server.app.listen({ host: "127.0.0.1", port: 0 });
      const feed = database.feeds.createFeed(session.user.id, {
        title: "Rule save feed",
        feedUrl: "https://rules.example.test/feed",
      });
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: feed.title,
          siteUrl: null,
          articles: ["Match first", "Match second", "Other"].map((title) => ({
            externalId: title,
            title,
            url: null,
            author: null,
            publishedAt: null,
            summary: "",
            imageUrl: null,
            feedContentHtml: null,
          })),
        },
      });
      const headers = {
        cookie: `feedfold_session=${session.token}`,
        "content-type": "application/json",
      };
      const get = <T>(path: string) => json<T>(`${origin}${path}`, { headers });
      const existing =
        operation === "update"
          ? database.rules.createRule(session.user.id, {
              name: "Previous rule",
              feedId: feed.id,
              conditions: [{ field: "title", pattern: "Other" }],
              conditionOperator: "or",
              action: "hide",
              enabled: false,
            })
          : null;
      const beforeRules = await get<{ rules: Rule[] }>("/api/rules");
      const beforeArticles = await get<{ articles: Article[] }>("/api/articles?state=all");
      const readMatches = () =>
        database.connection
          .prepare("SELECT * FROM article_rule_matches ORDER BY feed_id, article_id, rule_id")
          .all();
      const beforeMatches = readMatches();
      // Fail only after an earlier article was updated in this same save.
      database.connection.exec(`
        CREATE TRIGGER interrupt_rule_save BEFORE UPDATE OF is_read ON library_articles
        WHEN NEW.is_read = 1 AND EXISTS (
          SELECT 1 FROM library_articles WHERE user_id = NEW.user_id AND is_read = 1
        )
        BEGIN SELECT RAISE(ABORT, 'article update interrupted'); END;
      `);
      const save = () =>
        fetch(`${origin}/api/rules${existing ? `/${existing.id}` : ""}`, {
          method: existing ? "PATCH" : "POST",
          headers,
          body: JSON.stringify({
            name: "Read matching articles",
            feedId: feed.id,
            conditions: [{ field: "title", pattern: "Match" }],
            conditionOperator: "and",
            action: "mark_read",
            enabled: true,
          }),
        });

      const failed = await save();
      expect(failed.status).toBe(500);
      expect(await get("/api/rules")).toEqual(beforeRules);
      expect(await get("/api/articles?state=all")).toEqual({
        ...beforeArticles,
        snapshotId: expect.any(String),
      });
      expect(readMatches()).toEqual(beforeMatches);

      database.connection.exec("DROP TRIGGER interrupt_rule_save");
      const succeeded = await save();
      expect(succeeded.status).toBe(200);
      const saved = (await succeeded.json()) as Rule;
      expect(saved).toMatchObject({
        name: "Read matching articles",
        action: "mark_read",
        enabled: true,
        matchedCount: 2,
      });
      expect(await get("/api/rules")).toEqual({ rules: [saved] });
      const afterArticles = await get<{ articles: Article[] }>("/api/articles?state=all");
      expect(afterArticles.articles.map(({ title, isRead }) => ({ title, isRead }))).toEqual(
        expect.arrayContaining([
          { title: "Match first", isRead: true },
          { title: "Match second", isRead: true },
          { title: "Other", isRead: false },
        ]),
      );
      expect(readMatches()).toHaveLength(2);
    },
  );

  it("requires a session and keeps each account's data isolated", async () => {
    const directory = await mkdtemp(join(tmpdir(), "feedfold-auth-test-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const database = new AppDatabase(join(directory, "feedfold.db"));
    const authService = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const extraction = new ExtractionQueue(database.extractions, 1, 1_000);
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader((task) => database.feeds.runOutbound(task), 1_000),
      1,
    );
    const app = await createApp({
      ...createApplicationServices({
        credentialCipher: null,
        database,
        extractionQueue: extraction,
        refreshService: refresh,
      }),
      authService,
    });
    cleanups.push(async () => {
      await app.close();
      await Promise.all([refresh.stop(), extraction.stop()]);
      database.close();
    });

    expect((await app.inject({ method: "GET", url: "/api/bootstrap" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: TEST_ACCOUNTS[0],
        })
      ).statusCode,
    ).toBe(401);

    const register = async (account: (typeof TEST_ACCOUNTS)[number]): Promise<string> => {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/register",
        payload: account,
      });
      expect(response.statusCode).toBe(201);
      const setCookie = response.headers["set-cookie"];
      const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0];
      if (!cookie) throw new Error("Registration did not return a session cookie");
      return cookie;
    };
    const registrationCookie = await register(TEST_ACCOUNTS[0]);
    expect(registrationCookie).toMatch(/^feedfold_session=/);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/auth/session",
          headers: { cookie: registrationCookie },
        })
      ).json(),
    ).toEqual({
      readerVersion: expect.any(String),
      user: {
        id: expect.stringMatching(/^[a-f0-9]{32}$/),
        username: "reader",
        hasPassword: true,
      },
    });

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { username: "READER", password: "another-password" },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({
      error: "The account could not be created. Choose another name or try again.",
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { username: "reader", password: "wrong-password" },
        })
      ).statusCode,
    ).toBe(401);

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: TEST_ACCOUNTS[0],
    });
    expect(login.statusCode).toBe(200);
    const loginSetCookie = login.headers["set-cookie"];
    const readerCookie = (
      Array.isArray(loginSetCookie) ? loginSetCookie[0] : loginSetCookie
    )?.split(";", 1)[0];
    if (!readerCookie) throw new Error("Login did not return a session cookie");
    const partnerCookie = await register(TEST_ACCOUNTS[1]);

    const folderResponse = await app.inject({
      method: "POST",
      url: "/api/folders",
      headers: { cookie: readerCookie },
      payload: { name: "Reader folder", parentId: null },
    });
    expect(folderResponse.statusCode).toBe(200);
    const folder = folderResponse.json() as { id: number };

    const feedUrl = "https://shared.example.test/feed";
    const readerFeedResponse = await app.inject({
      method: "POST",
      url: "/api/feeds",
      headers: { cookie: readerCookie },
      payload: {
        sourceKind: "published",
        title: "Reader copy",
        feedUrl,
        folderId: folder.id,
      },
    });
    const partnerFeedResponse = await app.inject({
      method: "POST",
      url: "/api/feeds",
      headers: { cookie: partnerCookie },
      payload: {
        sourceKind: "published",
        title: "Partner copy",
        feedUrl,
        folderId: null,
      },
    });
    expect(readerFeedResponse.statusCode).toBe(200);
    expect(partnerFeedResponse.statusCode).toBe(200);
    const readerFeed = readerFeedResponse.json() as { id: number };
    const partnerFeed = partnerFeedResponse.json() as { id: number };

    completeFeedRefresh(database.feeds, readerFeed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Reader copy",
        siteUrl: null,
        articles: [
          {
            externalId: "private-story",
            title: "Reader-only story",
            url: null,
            author: null,
            publishedAt: null,
            summary: "Private reading state",
            imageUrl: null,
            feedContentHtml: null,
          },
        ],
      },
    });
    const articleId = database.connection
      .prepare(
        `SELECT articles.id
         FROM feed_articles
         JOIN articles ON articles.id = feed_articles.article_id
         WHERE feed_articles.feed_id = ? AND articles.external_id = ?`,
      )
      .pluck()
      .get(readerFeed.id, "private-story") as number;

    const readerBootstrap = await app.inject({
      method: "GET",
      url: "/api/bootstrap",
      headers: { cookie: readerCookie },
    });
    const partnerBootstrap = await app.inject({
      method: "GET",
      url: "/api/bootstrap",
      headers: { cookie: partnerCookie },
    });
    expect(readerBootstrap.json()).toMatchObject({
      counts: { all: 1 },
      feeds: [{ id: readerFeed.id, title: "Reader copy" }],
    });
    expect(partnerBootstrap.json()).toMatchObject({
      counts: { all: 1 },
      feeds: [{ id: partnerFeed.id, title: "Partner copy" }],
      folders: [],
    });

    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/articles/${articleId}`,
          headers: { cookie: partnerCookie },
        })
      ).statusCode,
    ).toBe(200);
    const translationWithoutAi = await app.inject({
      method: "POST",
      url: `/api/articles/${articleId}/translation`,
      headers: { cookie: readerCookie },
      payload: { sourceKind: "excerpt" },
    });
    expect(translationWithoutAi.statusCode).toBe(422);
    expect(translationWithoutAi.json()).toMatchObject({ code: "AI_NOT_CONFIGURED" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/articles/${articleId}/translation`,
          headers: { cookie: partnerCookie },
          payload: { sourceKind: "excerpt" },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/feeds/${partnerFeed.id}`,
          headers: { cookie: readerCookie },
          payload: { title: "Stolen" },
        })
      ).statusCode,
    ).toBe(404);
    const crossAccountRefresh = await app.inject({
      method: "POST",
      url: "/api/refresh",
      headers: { cookie: readerCookie },
      payload: { feedIds: [partnerFeed.id] },
    });
    expect(crossAccountRefresh.json()).toEqual({ requested: 0, refreshingFeedIds: [] });

    completeFeedRefresh(database.feeds, readerFeed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Reader copy",
        siteUrl: null,
        articles: [
          {
            externalId: "stale-update",
            title: "Stale update",
            url: null,
            author: null,
            publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
            summary: "Old enough to clear",
            imageUrl: null,
            feedContentHtml: null,
          },
          {
            externalId: "fresh-update",
            title: "Fresh update",
            url: null,
            author: null,
            publishedAt: "2999-01-01T00:00:00.000Z",
            summary: "Too new to clear",
            imageUrl: null,
            feedContentHtml: null,
          },
        ],
      },
    });
    const previewOlder = await app.inject({
      method: "POST",
      url: "/api/articles/mark-read/preview",
      headers: { cookie: readerCookie },
      payload: { state: "unread", folderId: folder.id, olderThanDays: 1 },
    });
    expect(previewOlder.statusCode).toBe(200);
    const { count, olderThan } = previewOlder.json();
    expect(count).toBe(1);
    const olderInFolder = {
      state: "unread",
      folderId: folder.id,
      olderThan,
      confirmedCount: count,
    };
    const markOlder = await app.inject({
      method: "POST",
      url: "/api/articles/mark-read",
      headers: { cookie: readerCookie },
      payload: olderInFolder,
    });
    expect(markOlder.statusCode).toBe(200);
    expect(markOlder.json()).toEqual({ updated: 1 });
    const readerUnread = await app.inject({
      method: "GET",
      url: "/api/articles?state=unread",
      headers: { cookie: readerCookie },
    });
    expect(
      (readerUnread.json() as { articles: Article[] }).articles.map((article) => article.title),
    ).toEqual(["Fresh update", "Reader-only story"]);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/articles/mark-read",
          headers: { cookie: readerCookie },
          payload: { articleIds: [articleId] },
        })
      ).json(),
    ).toEqual({ updated: 1 });
    expect(database.articles.getArticle(1, articleId)).toMatchObject({ isRead: true });
    database.articles.updateArticleState(1, articleId, { isRead: false });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/articles/mark-read",
          headers: { cookie: readerCookie },
          payload: olderInFolder,
        })
      ).json(),
    ).toEqual({ updated: 0 });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/articles/mark-read",
          headers: { cookie: partnerCookie },
          payload: olderInFolder,
        })
      ).json(),
    ).toEqual({ updated: 0 });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/articles/mark-read/preview",
          headers: { cookie: readerCookie },
          payload: { state: "unread", olderThanDays: 4 },
        })
      ).statusCode,
    ).toBe(400);

    const savedSettings = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: readerCookie },
      payload: {
        pollIntervalMinutes: 30,
        groupRelatedArticles: false,
        markReadOnScroll: false,
        showYouTubeDescriptions: true,
        duplicateArticleWindowDays: 30,
        translationLanguage: "Polish",
        summaryPrompt: "Summarize with one concise paragraph.",
        translationPrompt: "Translate every marked fragment and return the required JSON object.",
        customPromptChanges: [
          ...DEFAULT_CUSTOM_PROMPTS.map((remove) => ({ remove })),
          {
            add: {
              id: "5caa245e-f441-4d33-95cc-287f50f07b91",
              name: "Find decisions",
              prompt: "List the decisions and who made each one.",
            },
          },
        ],
      },
    });
    expect(savedSettings.json()).toMatchObject({
      pollIntervalMinutes: 30,
      groupRelatedArticles: false,
      markReadOnScroll: false,
      showYouTubeDescriptions: true,
      duplicateArticleWindowDays: 30,
      translationLanguage: "Polish",
      summaryPrompt: "Summarize with one concise paragraph.",
      translationPrompt: "Translate every marked fragment and return the required JSON object.",
      customPrompts: [
        {
          id: "5caa245e-f441-4d33-95cc-287f50f07b91",
          name: "Find decisions",
          prompt: "List the decisions and who made each one.",
        },
      ],
    });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/settings",
          headers: { cookie: readerCookie },
          payload: { translationLanguage: "   " },
        })
      ).statusCode,
    ).toBe(400);
    for (const pollIntervalMinutes of [5, 10, 30, 180, 360, 720]) {
      const response = await app.inject({
        method: "PATCH",
        url: "/api/settings",
        headers: { cookie: readerCookie },
        payload: { pollIntervalMinutes },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ pollIntervalMinutes });
    }
    for (const pollIntervalMinutes of [15, 20, 60]) {
      expect(
        (
          await app.inject({
            method: "PATCH",
            url: "/api/settings",
            headers: { cookie: readerCookie },
            payload: { pollIntervalMinutes },
          })
        ).statusCode,
      ).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/settings",
          headers: { cookie: readerCookie },
          payload: { duplicateArticleWindowDays: 14 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/settings",
          headers: { cookie: readerCookie },
          payload: { summaryPrompt: "   " },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bootstrap",
          headers: { cookie: partnerCookie },
        })
      ).json<BootstrapData>().settings,
    ).toMatchObject({
      groupRelatedArticles: true,
      markReadOnScroll: true,
      showYouTubeDescriptions: false,
      duplicateArticleWindowDays: 7,
      translationLanguage: "English",
      summaryPrompt: DEFAULT_ARTICLE_SUMMARY_PROMPT,
      translationPrompt: DEFAULT_ARTICLE_TRANSLATION_PROMPT,
      customPrompts: DEFAULT_CUSTOM_PROMPTS,
    });

    const rejectedLegacyRule = await app.inject({
      method: "POST",
      url: "/api/rules",
      headers: { cookie: readerCookie },
      payload: {
        name: "Legacy keep rule",
        feedId: readerFeed.id,
        folderId: null,
        field: "title",
        pattern: "reader",
        action: "keep",
        enabled: false,
      },
    });
    expect(rejectedLegacyRule.statusCode).toBe(400);

    const keepRuleResponse = await app.inject({
      method: "POST",
      url: "/api/rules",
      headers: { cookie: readerCookie },
      payload: {
        name: "Keep reader stories",
        feedId: readerFeed.id,
        folderId: null,
        conditions: [
          { field: "title", pattern: "reader" },
          { field: "summary", pattern: "private" },
        ],
        conditionOperator: "or",
        action: "keep",
        enabled: false,
      },
    });
    expect(keepRuleResponse.statusCode).toBe(200);
    expect(keepRuleResponse.json()).toMatchObject({
      name: "Keep reader stories",
      conditions: [
        { field: "title", pattern: "reader" },
        { field: "summary", pattern: "private" },
      ],
      conditionOperator: "or",
      action: "keep",
      enabled: false,
      matchedCount: 1,
    });

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/feeds/${partnerFeed.id}`,
          headers: { cookie: readerCookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/feeds/${readerFeed.id}`,
          headers: { cookie: readerCookie },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/articles/${articleId}`,
          headers: { cookie: readerCookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bootstrap",
          headers: { cookie: readerCookie },
        })
      ).json(),
    ).toMatchObject({ counts: { all: 0 }, feeds: [] });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bootstrap",
          headers: { cookie: partnerCookie },
        })
      ).json(),
    ).toMatchObject({
      feeds: [{ id: partnerFeed.id, title: "Partner copy" }],
    });

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/logout",
          headers: { cookie: readerCookie },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bootstrap",
          headers: { cookie: readerCookie },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("uses the folder title and feed URL when OPML omits text labels", async () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const auth = new AuthService(database.auth);
    const { username, password } = TEST_ACCOUNTS[0];
    const session = await auth.register(username, password);
    assert(session);
    const server = await createTestApp(database, auth);
    cleanups.push(() => server.close());
    const response = await server.app.inject({
      method: "POST",
      url: "/api/opml/import",
      headers: { cookie: `feedfold_session=${session.token}` },
      payload: {
        opml: `<opml version="2.0"><body>
          <outline title="News"><outline xmlUrl="https://example.test/feed"/></outline>
        </body></opml>`,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<ImportResult>().imported).toBe(1);
    const { feeds, folders } = database.bootstrap.getBootstrap(session.user.id);
    expect(folders).toMatchObject([{ name: "News" }]);
    expect(feeds).toMatchObject([{ title: "https://example.test/feed", folderId: folders[0]?.id }]);
  });

  it("keeps usable subscriptions when OPML contains invalid optional website links", () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const result = database.opml.import(
      1,
      `<opml version="2.0"><body>
      <outline text="News"><outline text="One" xmlUrl="https://example.test/one" htmlUrl="not a link"/></outline>
      <outline text="News"><outline text="Two" xmlUrl="https://example.test/two" htmlUrl="https://example.test/"/></outline>
    </body></opml>`,
    );
    expect(result.imported).toBe(2);
    const { feeds, folders } = database.bootstrap.getBootstrap(1);
    expect(folders).toHaveLength(1);
    expect(feeds).toMatchObject([
      { title: "One", folderId: folders[0]?.id, siteUrl: null },
      { title: "Two", folderId: folders[0]?.id, siteUrl: "https://example.test/" },
    ]);
  });

  it("imports nested folders, refreshes subscriptions, applies parent-folder rules, and exports OPML", async () => {
    let feedBase = "";
    const feedServer = createServer((request, response) => {
      if (request.url === "/feed") {
        response.writeHead(200, { "Content-Type": "application/rss+xml" });
        response.end(`<?xml version="1.0"?><rss version="2.0"><channel>
          <title>Remote feed title</title><link>${feedBase}</link><description>Example</description>
          <item><guid>noise</guid><title>Noisy weekly roundup</title><link>${feedBase}/missing-noise</link>
            <description><![CDATA[<p>Feed fallback for noise.</p>]]></description></item>
          <item><guid>keep</guid><title>Keep this story</title><link>${feedBase}/missing-keep</link>
            <description><![CDATA[<p>Feed fallback worth reading.</p><img src="/keep.jpg" alt="Keep">]]></description></item>
        </channel></rss>`);
        return;
      }
      response.writeHead(503).end("article unavailable");
    });
    feedBase = await listen(feedServer);

    const directory = await mkdtemp(join(tmpdir(), "feedfold-api-test-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const database = new AppDatabase(join(directory, "feedfold.db"));
    const authService = new AuthService(database.auth);
    expect(
      await authService.register(TEST_ACCOUNTS[0].username, TEST_ACCOUNTS[0].password),
    ).not.toBeNull();
    const extraction = new ExtractionQueue(database.extractions, 2, 2_000, fetch);
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        2_000,
        undefined,
        fetch,
      ),
      2,
    );
    const app = await createApp({
      ...createApplicationServices({
        credentialCipher: null,
        database,
        extractionQueue: extraction,
        refreshService: refresh,
      }),
      authService,
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const apiBase = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    cleanups.push(async () => {
      await app.close();
      await Promise.all([refresh.stop(), extraction.stop()]);
      database.close();
    });

    expect(await json(`${apiBase}/health`)).toEqual({ status: "ok" });
    expect((await fetch(`${apiBase}/api/bootstrap`)).status).toBe(401);
    const rejectedLogin = await fetch(`${apiBase}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "reader", password: "wrong-password" }),
    });
    expect(rejectedLogin.status).toBe(401);
    const login = await fetch(`${apiBase}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(TEST_ACCOUNTS[0]),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    if (!cookie) throw new Error("Login did not return a session cookie");
    const asReader = <T>(path: string, init?: RequestInit): Promise<T> => {
      const headers = new Headers(init?.headers);
      headers.set("Cookie", cookie);
      return json<T>(`${apiBase}${path}`, { ...init, headers });
    };
    const opml = `<?xml version="1.0"?><opml version="2.0"><body>
      <outline text="Parent"><outline text="Child">
        <outline type="rss" text="My saved label" title="My saved label" xmlUrl="${feedBase}/feed" htmlUrl="${feedBase}"/>
      </outline></outline><outline text="Someday"/>
    </body></opml>`;
    const imported = await asReader<ImportResult>("/api/opml/import", {
      method: "POST",
      body: JSON.stringify({ opml }),
    });
    expect(imported).toEqual({ imported: 1, duplicates: 0, failed: [] });
    await refresh.waitForIdle();
    await extraction.waitForIdle();

    const duplicate = await asReader<ImportResult>("/api/opml/import", {
      method: "POST",
      body: JSON.stringify({ opml }),
    });
    expect(duplicate).toEqual({ imported: 0, duplicates: 1, failed: [] });

    const bootstrap = await asReader<BootstrapData>("/api/bootstrap");
    expect(bootstrap.folders.map((folder) => folder.name)).toEqual(["Child", "Parent", "Someday"]);
    expect(bootstrap.settings.markReadOnScroll).toBe(true);
    expect(
      await asReader("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ markReadOnScroll: false }),
      }),
    ).toMatchObject({ markReadOnScroll: false });
    expect((await asReader<BootstrapData>("/api/bootstrap")).settings).toMatchObject({
      markReadOnScroll: false,
    });
    const parent = bootstrap.folders.find((folder) => folder.name === "Parent");
    const child = bootstrap.folders.find((folder) => folder.name === "Child");
    expect(child?.parentId).toBe(parent?.id);
    expect(bootstrap.folders.map(({ name, unreadCount }) => [name, unreadCount])).toEqual([
      ["Child", 2],
      ["Parent", 2],
      ["Someday", 0],
    ]);
    expect(bootstrap.feeds.find((feed) => feed.title === "My saved label")).toMatchObject({
      title: "My saved label",
      folderId: child?.id,
    });
    expect(bootstrap.counts).toMatchObject({ unread: 2, all: 2 });

    const criteria = {
      feedId: null,
      folderId: parent?.id,
      conditions: [
        { field: "title", pattern: "weekly roundup" },
        { field: "content", pattern: "WORTH READING" },
      ],
      conditionOperator: "and",
    };
    const preview = () =>
      asReader("/api/rules/preview", { method: "POST", body: JSON.stringify(criteria) });
    expect(await preview()).toMatchObject({ total: 2, matchedCount: 0, matches: [] });
    criteria.conditionOperator = "or";
    expect(await preview()).toMatchObject({
      total: 2,
      matchedCount: 2,
      matches: expect.arrayContaining([
        expect.objectContaining({ title: "Keep this story" }),
        expect.objectContaining({ title: "Noisy weekly roundup" }),
      ]),
    });
    criteria.conditions.pop();
    expect(await preview()).toMatchObject({
      total: 2,
      matchedCount: 1,
      matches: [{ title: "Noisy weekly roundup", feedTitle: "My saved label" }],
    });
    expect(await asReader("/api/rules")).toEqual({ rules: [] });
    expect((await asReader<BootstrapData>("/api/bootstrap")).counts.unread).toBe(2);

    const rule = await asReader<Rule>("/api/rules", {
      method: "POST",
      body: JSON.stringify({ ...criteria, name: "Remove roundups", action: "hide", enabled: true }),
    });
    expect(rule.matchedCount).toBe(1);
    expect(await preview()).toMatchObject({ total: 2, matchedCount: 1 });
    database.rules.recomputeRulesForArticle(
      database.connection
        .prepare("SELECT id FROM articles WHERE external_id = 'noise'")
        .pluck()
        .get() as number,
    );
    database.rules.recomputeRulesForArticle(
      database.connection
        .prepare("SELECT id FROM articles WHERE external_id = 'noise'")
        .pluck()
        .get() as number,
    );
    const rules = await asReader<{ rules: Rule[] }>("/api/rules");
    expect(rules.rules[0]?.matchedCount).toBe(1);
    const hidden = (filter = "") =>
      asReader<{ articles: Article[] }>(`/api/articles?state=hidden${filter}`);
    for (const filter of [
      "",
      `&feedId=${bootstrap.feeds[0]?.id}&search=roundup`,
      `&folderId=${parent?.id}`,
    ]) {
      expect((await hidden(filter)).articles).toMatchObject([
        { title: "Noisy weekly roundup", hiddenByRuleIds: [rule.id] },
      ]);
    }
    expect((await hidden("&search=Keep")).articles).toEqual([]);

    const disabledRule = await asReader<Rule>(`/api/rules/${rule.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: false }),
    });
    expect(disabledRule).toMatchObject({ enabled: false, matchedCount: 1 });
    expect((await hidden()).articles).toEqual([]);
    const visibleWhileDisabled = await asReader<{ articles: Article[] }>("/api/articles?state=all");
    expect(new Set(visibleWhileDisabled.articles.map((article) => article.title))).toEqual(
      new Set(["Noisy weekly roundup", "Keep this story"]),
    );

    const enabledRule = await asReader<Rule>(`/api/rules/${rule.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: true }),
    });
    expect(enabledRule).toMatchObject({ enabled: true, matchedCount: 1 });
    expect(
      (await asReader<{ articles: Article[] }>("/api/articles?state=all")).articles.map(
        (article) => article.title,
      ),
    ).toEqual(["Keep this story"]);

    expect(
      await asReader(`/api/folders/${child?.id}`, {
        method: "PATCH",
        body: JSON.stringify({ parentId: null }),
      }),
    ).toMatchObject({ parentId: null, unreadCount: 2 });
    expect((await hidden()).articles).toEqual([]);
    const movedOut = await asReader<{ articles: Article[] }>("/api/articles?state=all");
    expect(new Set(movedOut.articles.map((article) => article.title))).toEqual(
      new Set(["Noisy weekly roundup", "Keep this story"]),
    );
    expect((await asReader<{ rules: Rule[] }>("/api/rules")).rules[0]?.matchedCount).toBe(0);
    expect(
      await asReader(`/api/folders/${child?.id}`, {
        method: "PATCH",
        body: JSON.stringify({ parentId: parent?.id }),
      }),
    ).toMatchObject({ parentId: parent?.id, unreadCount: 1 });
    expect(
      (await asReader<BootstrapData>("/api/bootstrap")).folders.map(({ name, unreadCount }) => [
        name,
        unreadCount,
      ]),
    ).toEqual([
      ["Child", 1],
      ["Parent", 1],
      ["Someday", 0],
    ]);

    const listed = await asReader<{ articles: Article[] }>("/api/articles?state=all");
    expect(listed.articles.map((article) => article.title)).toEqual(["Keep this story"]);
    const keep = listed.articles[0];
    assert.isDefined(keep);
    expect(keep).toMatchObject({ contentHtml: null, imageUrl: `${feedBase}/keep.jpg` });
    expect(keep.feedContentHtml).toBeNull();
    const detail = await asReader<Article>(`/api/articles/${keep.id}`);
    expect(detail.feedContentHtml).toContain("Feed fallback worth reading");
    expect(detail.contentHtml).toBeNull();
    const updated = await asReader<Article>(`/api/articles/${keep.id}/state`, {
      method: "PATCH",
      body: JSON.stringify({ isRead: true, isSaved: true }),
    });
    expect(updated).toMatchObject({ isRead: true, isSaved: true });
    expect(await asReader<Article>(`/api/articles/${keep.id}`)).toMatchObject({
      id: keep.id,
      isRead: true,
      isSaved: true,
      imageUrl: `${feedBase}/keep.jpg`,
    });
    expect((await asReader<Article>(`/api/articles/${keep.id}`)).feedContentHtml).toContain(
      "Feed fallback worth reading",
    );

    const retry = await asReader<Article>(`/api/articles/${keep.id}/extract`, {
      method: "POST",
    });
    expect(["pending", "processing"]).toContain(retry.extractionStatus);
    await extraction.waitForIdle();
    expect(await asReader<Article>(`/api/articles/${keep.id}`)).toMatchObject({
      extractionStatus: "failed",
      contentHtml: null,
      feedContentHtml: expect.stringContaining("Feed fallback worth reading"),
      extractionError: "The source page returned HTTP 503.",
    });

    const exported = await fetch(`${apiBase}/api/opml/export`, { headers: { Cookie: cookie } });
    expect(exported.headers.get("content-disposition")).toContain("feedfold-subscriptions.opml");
    const exportedText = await exported.text();
    expect(exportedText).toContain('text="Parent"');
    expect(exportedText).toContain('text="Child"');
    expect(exportedText).toContain('text="Someday"');
    expect(exportedText).toContain(`xmlUrl="${feedBase}/feed"`);
    expect(exportedText).not.toContain("Keep this story");
  });
});
