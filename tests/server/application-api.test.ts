import Sqlite from "better-sqlite3";
import { assert, describe, expect, it } from "vitest";
import { DesktopApi } from "../../src/desktop/api.js";
import { createApp } from "../../src/server/app.js";
import {
  type ApplicationRuntimeOptions,
  type ApplicationServices,
  createApplicationRuntime,
} from "../../src/server/runtime/application-runtime.js";
import { RUNTIME_CONFIGURATION } from "../../src/server/runtime/configuration.js";
import { DESKTOP_POLICY } from "../../src/server/service-policy.js";
import { desktopReader } from "../helpers/desktop.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { serve } from "../helpers/publisher.js";
import { webReader } from "../helpers/reader-api.js";
import { afterTest, temporaryPath } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";

function testRuntime(options: Partial<ApplicationRuntimeOptions> = {}): ApplicationServices {
  return createApplicationRuntime({
    servicePolicy: DESKTOP_POLICY,
    databasePath: ":memory:",
    configuration: {
      ...RUNTIME_CONFIGURATION,
      feedFetchTimeoutMs: 1_000,
      articleFetchTimeoutMs: 1_000,
      webFeedLoadTimeoutMs: 4_000,
    },
    credentialCipher: null,
    ...options,
  });
}

function desktopServices(options?: Partial<ApplicationRuntimeOptions>) {
  const services = testRuntime(options);
  afterTest(services.close);
  return services;
}

async function transportClient(
  transport: "web" | "desktop",
  options?: Partial<ApplicationRuntimeOptions>,
) {
  if (transport === "desktop") {
    const services = desktopServices(options);
    return { services, client: desktopReader(new DesktopApi(services)) };
  }
  const services = testRuntime(options);
  const app = await createApp({
    ...services,
    authService: createTestAuth(services.database),
  });
  afterTest(() => app.close());
  const cookie = await registerReader(app, "contract-reader");
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  return { services, client: webReader(origin, cookie) };
}

describe("local application API", () => {
  it("preserves omitted folder fields, rejects undefined edits, and clears an explicit parent", async () => {
    const services = desktopServices();
    const application = new DesktopApi(services);
    const reader = desktopReader(application);
    const parent = await reader.createFolder({ name: "Reading" });
    const child = await reader.createFolder({ name: "News", parentId: parent.id });

    await expect(reader.updateFolder(child.id, { name: "Daily" })).resolves.toMatchObject({
      name: "Daily",
      parentId: parent.id,
    });
    await expect(
      application.invoke({
        operation: "updateFolder",
        payload: { id: child.id, input: { name: "Invalid", parentId: undefined } },
      }),
    ).resolves.toMatchObject({ ok: false, error: { status: 400 } });
    expect(services.database.folders.getFolder(1, child.id)).toMatchObject({
      name: "Daily",
      parentId: parent.id,
    });
    await expect(reader.updateFolder(child.id, { parentId: null })).resolves.toMatchObject({
      name: "Daily",
      parentId: null,
    });
  });

  it("publishes committed management changes and leaves failed edits silent", async () => {
    const services = desktopServices();
    const { database } = services;
    const application = new DesktopApi(services);
    const reader = desktopReader(application);
    const observedNames: string[][] = [];
    application.onDataChanged(() => {
      observedNames.push(database.getBootstrap(1).folders.map(({ name }) => name));
    });
    const folder = await reader.createFolder({ name: "Reading" });
    expect(observedNames).toEqual([["Reading"]]);
    await expect(reader.updateFolder(folder.id, { parentId: folder.id })).rejects.toThrow();
    await reader.bootstrap();
    expect(observedNames).toEqual([["Reading"]]);
    await reader.updateFolder(folder.id, { name: "News" });
    await reader.deleteFolder(folder.id);
    expect(observedNames).toEqual([["Reading"], ["News"], []]);
  });

  it("starts with no subscriptions and keeps the library empty on restart", async () => {
    const path = temporaryPath();
    for (const launch of ["first launch", "restart"]) {
      const runtime = createApplicationRuntime({
        servicePolicy: DESKTOP_POLICY,
        databasePath: path,
        configuration: RUNTIME_CONFIGURATION,
        credentialCipher: null,
      });
      try {
        const reader = desktopReader(new DesktopApi(runtime));
        expect((await reader.bootstrap()).feeds, launch).toEqual([]);
      } finally {
        await runtime.close();
      }
    }
  });

  it("opens a local session during a library write and records the visit after it finishes", async () => {
    const databasePath = temporaryPath();
    const services = desktopServices({ databasePath });
    const reader = desktopReader(new DesktopApi(services));
    const sqlite = services.database.connection;
    sqlite.pragma("busy_timeout = 25");
    const earlier = "2000-01-01T00:00:00.000Z";
    sqlite.prepare("UPDATE users SET last_active_at = ? WHERE id = 1").run(earlier);
    const writer = new Sqlite(databasePath);
    try {
      writer.exec("BEGIN IMMEDIATE");
      await expect(reader.session()).resolves.toMatchObject({ id: "local" });
    } finally {
      writer.close();
    }
    const active = sqlite.prepare("SELECT last_active_at FROM users WHERE id = 1").pluck();
    await expect.poll(() => active.get()).not.toBe(earlier);
  });

  it("records local activity and exports subscriptions without signing in", async () => {
    const services = desktopServices();
    const { database } = services;
    const application = new DesktopApi(services);
    const reader = desktopReader(application);

    expect(await reader.authConfig()).toMatchObject({
      registrationAvailable: false,
      passkeysAvailable: false,
    });
    database.connection
      .prepare("UPDATE users SET last_active_at = '2000-01-01T00:00:00.000Z' WHERE id = 1")
      .run();
    await expect(reader.session()).resolves.toEqual({
      id: "local",
      username: "On this Mac",
      hasPassword: false,
    });
    expect(
      database.connection.prepare("SELECT last_active_at FROM users WHERE id = 1").pluck().get(),
    ).not.toBe("2000-01-01T00:00:00.000Z");

    await reader.createFeed({
      sourceKind: "published",
      title: "Desktop feed",
      feedUrl: "https://example.test/feed.xml",
      paused: true,
    });
    const opml = await application.invoke({ operation: "exportOpml" });
    expect(opml).toMatchObject({
      ok: true,
      value: expect.stringContaining('xmlUrl="https://example.test/feed.xml"'),
    });
  });

  it.each(["web", "desktop"] as const)(
    "accepts the shared reading and management inputs through %s",
    async (transport) => {
      const { services, client } = await transportClient(transport);
      const { database } = services;

      const parent = await client.createFolder({ name: "Reading" });
      expect(parent).toMatchObject({ parentId: null, ordering: null, sortDirection: null });
      const folder = await client.createFolder({
        name: "Updates",
        parentId: parent.id,
        position: 7,
        sortDirection: "oldest",
      });
      expect(folder).toMatchObject({ parentId: parent.id, position: 7, sortDirection: "oldest" });
      expect(await client.updateFolder(folder.id, { position: 42 })).toMatchObject({
        position: 42,
      });
      await expect(client.updateFolder(folder.id, { position: -1 })).rejects.toMatchObject({
        status: 400,
      });
      expect((await client.bootstrap()).folders.find(({ id }) => id === folder.id)?.position).toBe(
        42,
      );

      const feed = await client.createFeed({
        sourceKind: "published",
        title: "Contract feed",
        feedUrl: "https://example.test/contracts.xml",
        folderId: folder.id,
      });
      expect(feed).toMatchObject({ paused: false, folderId: folder.id });
      completeFeedRefresh(database, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: feed.title,
          siteUrl: null,
          articles: ["Contract story", "Second story", "Third story"].map((title, index) => ({
            externalId: `contract-story-${index}`,
            title,
            url: null,
            author: null,
            publishedAt: `2026-10-0${index + 1}T12:00:00Z`,
            summary: "Available in both apps.",
            feedContentHtml: `<p>${title} content.</p>`,
            imageUrl: null,
          })),
        },
      });
      const query = {
        state: "all",
        feedId: feed.id,
        folderId: folder.id,
        search: "story",
        limit: 1,
      } as const;
      const firstPage = await client.articles(query);
      const article = firstPage.articles[0];
      assert.isDefined(article);
      expect(article).toMatchObject({ title: "Contract story", isRead: false, isSaved: false });
      expect(article.feedContentHtml).toBeNull();
      expect((await client.article(article.id)).feedContentHtml).toBe(
        "<p>Contract story content.</p>",
      );
      assert.isNotNull(firstPage.nextCursor);
      const nextPage = await client.articles({
        cursor: firstPage.nextCursor,
      });
      expect(nextPage.articles.map(({ title }) => title)).toEqual(["Second story"]);
      expect(nextPage.articles[0]?.feedContentHtml).toBeNull();
      expect((await client.articles({ ...query, search: "absent" })).articles).toEqual([]);
      expect(await client.updateArticleState(article.id, { isSaved: true })).toMatchObject({
        isSaved: true,
      });
      await expect(client.updateArticleState(article.id, {})).rejects.toMatchObject({
        status: 400,
      });
      expect((await client.article(article.id)).isSaved).toBe(true);
      expect((await client.bootstrap()).counts).toEqual({ all: 3, unread: 3, saved: 1 });

      const criteria = {
        feedId: feed.id,
        folderId: null,
        conditions: [{ field: "title" as const, pattern: "Contract" }],
        conditionOperator: "and" as const,
      };
      const preview = await client.previewRule(criteria);
      expect(preview).toEqual({
        total: 3,
        matchedCount: 1,
        matches: [{ id: article.id, title: article.title, feedTitle: article.feedTitle }],
      });
      expect((await client.article(article.id)).isRead).toBe(false);
      const rule = await client.createRule({
        ...criteria,
        name: "Read updates",
        action: "mark_read",
      });
      expect(rule).toMatchObject({ enabled: true, folderId: null, matchedCount: 1 });
      expect((await client.article(article.id)).isRead).toBe(true);
      await expect(client.updateRule(rule.id, { folderId: folder.id })).rejects.toThrow(
        "Choose either one feed or one folder for this rule.",
      );
      await client.updateSettings({ pollIntervalMinutes: 10 });
      expect((await client.bootstrap()).settings.pollIntervalMinutes).toBe(10);
    },
  );
  it.each(["web", "desktop"] as const)(
    "subscribes to a website, repairs its selection, and rejects invalid operations through %s",
    async (transport) => {
      let updated = false;
      const origin = await serve((_request, response) => {
        response.setHeader("Content-Type", "text/html");
        const titles = ["Alpha", "Beta", updated ? "Delta" : "Gamma"];
        response.end(
          `<!doctype html><title>Release updates</title><main><section aria-label="Releases">
          ${titles.map((title) => `<article><h2><a href="/${title}">${title}</a></h2><p>A release announcement.</p></article>`).join("")}
        </section></main>`,
        );
      });
      const sourceUrl = `${origin}/`;
      const { services, client } = await transportClient(transport, {
        servicePolicy: {
          ...DESKTOP_POLICY,
          quotas: { ...DESKTOP_POLICY.quotas, opmlFeedsPerImport: 1 },
        },
        webFeed: { allowPrivateNetworks: true, settleQuietMs: 100, settleTimeoutMs: 2_000 },
      });
      const analysis = await client.analyzeWebPage(sourceUrl);
      const candidate = analysis.candidates.find((candidate) => candidate.articles.length === 3);
      assert.isDefined(candidate);
      const feed = await client.createFeed({
        sourceKind: "web",
        feedUrl: analysis.pageUrl,
        webConfig: candidate.config,
      });
      const titles = async () =>
        (await client.articles({ state: "all", feedId: feed.id })).articles.map(
          (article) => article.title,
        );
      expect((await titles()).sort()).toEqual(["Alpha", "Beta", "Gamma"]);
      const analysisForEdit = await client.analyzeWebFeed(feed.id);
      expect(analysisForEdit.savedSelectionMatched).toBe(true);
      const selection = {
        savedSelectionId: analysisForEdit.savedSelectionId,
        config: candidate.config,
      };
      updated = true;
      await client.updateWebFeedSelection(feed.id, selection);
      expect((await titles()).sort()).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
      await expect(client.analyzeWebFeed(999_999)).rejects.toMatchObject({ status: 404 });
      await expect(client.updateWebFeedSelection(999_999, selection)).rejects.toMatchObject({
        status: 404,
      });
      const published = services.database.feeds.createFeed(1, {
        title: "Published feed",
        feedUrl: "https://example.test/feed.xml",
      });
      await expect(client.analyzeWebFeed(published.id)).rejects.toMatchObject({ status: 400 });
      await expect(client.updateWebFeedSelection(published.id, selection)).rejects.toMatchObject({
        status: 400,
      });
      await expect(client.loadFullContent(999_999)).rejects.toMatchObject({ status: 404 });
      await expect(client.telegramArticleMedia(999_999)).rejects.toMatchObject({ status: 404 });
      await expect(client.xArticleMedia(999_999, "123")).rejects.toMatchObject({ status: 404 });
      await client.updateFeed(feed.id, { paused: true });
      await expect(client.refresh([feed.id])).rejects.toMatchObject({ status: 400 });
      await client.updateFeed(feed.id, { paused: false });
      await client.refresh([feed.id]);
      await services.refreshService.waitForIdle();
      expect((await client.feed(feed.id)).lastErrorKind).toBeNull();
      const opml = (outlines: string) =>
        new File(
          [`<?xml version="1.0"?><opml version="2.0"><body>${outlines}</body></opml>`],
          "feeds.opml",
        );
      const outline = `<outline text="Published feed" xmlUrl="${published.feedUrl}"/>`;
      expect(await client.importOpml(opml(outline))).toMatchObject({
        imported: 0,
        duplicates: 1,
        failed: [],
      });
      await expect(client.importOpml(opml(outline + outline))).rejects.toMatchObject({
        status: 429,
        code: "quota_exceeded",
      });
    },
    20_000,
  );
});
