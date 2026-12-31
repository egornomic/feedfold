import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, assert, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { ExtractionQueue } from "../../src/server/features/extraction/queue.js";
import { DefaultFeedSourceLoader } from "../../src/server/features/feeds/source-loader.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import type { Article, BootstrapData, ImportResult, Rule } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { replacePrompts } from "../helpers/prompts.js";
import { registerReader } from "../helpers/session.js";

const cleanups: Array<() => Promise<void> | void> = [];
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
      const database = new AppDatabase(":memory:");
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
      completeFeedRefresh(database, feed.id, {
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
      const failedPage = await get<{ articles: Article[] }>("/api/articles?state=all");
      expect(failedPage.articles).toEqual(beforeArticles.articles);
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
      expect(
        afterArticles.articles.toSorted((a, b) => a.title.localeCompare(b.title)),
      ).toMatchObject([
        { title: "Match first", isRead: true },
        { title: "Match second", isRead: true },
        { title: "Other", isRead: false },
      ]);
      expect(readMatches()).toHaveLength(2);
    },
  );

  async function twoReaders() {
    const database = new AppDatabase(":memory:");
    const { app, close } = await createTestApp(
      database,
      new AuthService(database.auth, 20, { maxAccounts: 2 }),
    );
    cleanups.push(() => database.close(), close);
    async function signUp(username: string) {
      const cookie = await registerReader(app, username);
      return (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
        app.inject({ method, url, headers: { cookie }, ...(payload && { payload }) });
    }
    return { database, reader: await signUp("reader"), partner: await signUp("partner") };
  }

  it("keeps subscriptions, read state and folder actions private on a shared feed", async () => {
    const { database, reader, partner } = await twoReaders();
    const folder = (await reader("POST", "/api/folders", { name: "Reader folder" })).json();
    const source = { sourceKind: "published", feedUrl: "https://shared.example.test/feed" };
    const readerFeed = (
      await reader("POST", "/api/feeds", {
        ...source,
        title: "Reader copy",
        folderId: folder.id,
      })
    ).json();
    const partnerFeed = (
      await partner("POST", "/api/feeds", { ...source, title: "Partner copy" })
    ).json();

    completeFeedRefresh(database, readerFeed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Reader copy",
        siteUrl: null,
        articles: [
          { title: "Shared story", publishedAt: null },
          {
            title: "Stale update",
            publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
          },
          { title: "Fresh update", publishedAt: new Date().toISOString() },
        ].map((item) => ({
          ...item,
          externalId: item.title,
          url: null,
          author: null,
          summary: "News from the publisher.",
          imageUrl: null,
          feedContentHtml: null,
        })),
      },
    });
    const readList = async () =>
      (await reader("GET", "/api/articles?state=unread")).json<{ articles: Article[] }>().articles;
    const story = (await readList()).find((article) => article.title === "Shared story");
    assert.isDefined(story);
    const articleUrl = `/api/articles/${story.id}`;
    expect((await partner("GET", articleUrl)).json()).toMatchObject({
      title: "Shared story",
      feedId: partnerFeed.id,
    });
    expect((await reader("GET", "/api/bootstrap")).json()).toMatchObject({
      counts: { all: 3 },
      feeds: [{ id: readerFeed.id, title: "Reader copy" }],
    });
    const translation = await reader("POST", `${articleUrl}/translation`, {
      sourceKind: "excerpt",
    });
    expect(translation.statusCode).toBe(422);
    expect(translation.json()).toMatchObject({ code: "AI_NOT_CONFIGURED" });

    const otherFeed = `/api/feeds/${partnerFeed.id}`;
    expect((await reader("PATCH", otherFeed, { title: "Stolen" })).statusCode).toBe(404);
    expect((await reader("DELETE", otherFeed)).statusCode).toBe(404);
    expect((await reader("POST", "/api/refresh", { feedIds: [partnerFeed.id] })).json()).toEqual({
      requested: 0,
      refreshingFeedIds: [],
    });

    const mark = "/api/articles/mark-read";
    const preview = await reader("POST", `${mark}/preview`, {
      state: "unread",
      folderId: folder.id,
      olderThanDays: 1,
    });
    const { count, olderThan } = preview.json();
    expect(count).toBe(1);
    const olderInFolder = {
      state: "unread",
      folderId: folder.id,
      olderThan,
      confirmedCount: count,
    };
    expect((await partner("POST", mark, olderInFolder)).json()).toEqual({ updated: 0 });
    expect((await reader("POST", mark, olderInFolder)).json()).toEqual({ updated: 1 });
    expect((await readList()).map((article) => article.title).sort()).toEqual([
      "Fresh update",
      "Shared story",
    ]);
    expect((await reader("POST", mark, olderInFolder)).json()).toEqual({ updated: 0 });
    expect((await reader("POST", mark, { articleIds: [story.id] })).json()).toEqual({ updated: 1 });
    expect((await reader("GET", articleUrl)).json().isRead).toBe(true);
    expect((await partner("GET", articleUrl)).json().isRead).toBe(false);
    expect(
      (await reader("POST", `${mark}/preview`, { state: "unread", olderThanDays: 4 })).statusCode,
    ).toBe(400);

    expect((await reader("DELETE", `/api/feeds/${readerFeed.id}`)).statusCode).toBe(204);
    expect((await reader("GET", articleUrl)).statusCode).toBe(404);
    expect((await reader("GET", "/api/bootstrap")).json()).toMatchObject({
      counts: { all: 0 },
      feeds: [],
    });
    expect((await partner("GET", "/api/bootstrap")).json()).toMatchObject({
      counts: { all: 3, unread: 3 },
      folders: [],
      feeds: [{ id: partnerFeed.id, title: "Partner copy" }],
    });
  });

  it("persists settings for only the reader who changed them and rejects invalid replacements", async () => {
    const { database, reader, partner } = await twoReaders();
    const settings = async (account: typeof reader) =>
      (await account("GET", "/api/bootstrap")).json<BootstrapData>().settings;
    const original = await settings(partner);
    const prompt = {
      id: "5caa245e-f441-4d33-95cc-287f50f07b91",
      name: "Find decisions",
      prompt: "List the decisions and who made each one.",
    };
    const changes = {
      pollIntervalMinutes: 30,
      groupRelatedArticles: false,
      markReadOnScroll: false,
      showYouTubeDescriptions: true,
      duplicateArticleWindowDays: 30,
      translationLanguage: "Polish",
      summaryPrompt: "Summarize with one concise paragraph.",
      translationPrompt: "Translate every marked fragment and return the required JSON object.",
    };
    const update = (payload: object) => reader("PATCH", "/api/settings", payload);
    const saved = await update({
      ...changes,
      customPromptChanges: replacePrompts(database, 1, [prompt]),
    });
    expect(saved.json()).toMatchObject({ ...changes, customPrompts: [prompt] });
    for (const payload of [
      { translationLanguage: "   " },
      { summaryPrompt: "   " },
      { pollIntervalMinutes: 20 },
      { duplicateArticleWindowDays: 14 },
    ]) {
      expect((await update(payload)).statusCode).toBe(400);
    }
    expect(await settings(reader)).toMatchObject({ ...changes, customPrompts: [prompt] });
    expect(await settings(partner)).toEqual(original);
    for (const pollIntervalMinutes of [5, 10, 180, 360, 720]) {
      expect((await update({ pollIntervalMinutes })).json().pollIntervalMinutes).toBe(
        pollIntervalMinutes,
      );
    }
  });

  it("uses the folder title and feed URL when OPML omits text labels", async () => {
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const auth = new AuthService(database.auth);
    const session = await auth.register("reader", "reader-password");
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

    const database = new AppDatabase(":memory:");
    const authService = new AuthService(database.auth);
    const extraction = new ExtractionQueue(database.extractions, 2, 2_000, fetch);
    const refresh = new FeedRefreshService(
      database,
      new DefaultFeedSourceLoader(
        (task) => database.quotas.runOutbound(task),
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
    const apiBase = await app.listen({ host: "127.0.0.1", port: 0 });
    cleanups.push(async () => {
      await app.close();
      await Promise.all([refresh.stop(), extraction.stop()]);
      database.close();
    });

    expect(await json(`${apiBase}/health`)).toEqual({ status: "ok" });
    expect((await fetch(`${apiBase}/api/bootstrap`)).status).toBe(401);
    const cookie = await registerReader(app);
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
    const invalid = await app.inject({
      method: "POST",
      url: "/api/rules",
      headers: { cookie },
      payload: {
        name: "Missing conditions",
        folderId: parent?.id,
        field: "title",
        pattern: "weekly roundup",
        action: "hide",
      },
    });
    expect(invalid.statusCode).toBe(400);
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
