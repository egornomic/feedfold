import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, assert, describe, expect, it } from "vitest";
import { type ApiRuntime, createApiClient } from "../../src/client/api/api-client.js";
import { ApiError } from "../../src/client/api/api-contract.js";
import { createBrowserRequest } from "../../src/client/api/browser-api.js";
import { createApp } from "../../src/server/app.js";
import { ApplicationApi, type ApplicationApiServices } from "../../src/server/application-api.js";
import { applicationError } from "../../src/server/application-error.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import {
  type ApplicationRuntimeOptions,
  createApplicationRuntime,
} from "../../src/server/runtime/application-runtime.js";
import { RUNTIME_CONFIGURATION } from "../../src/server/runtime/configuration.js";
import { DESKTOP_POLICY } from "../../src/server/service-policy.js";
import { registerReader } from "../helpers/app.js";
import { completeFeedRefresh } from "../helpers/feeds.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function applicationServices(
  options: Partial<ApplicationRuntimeOptions> = {},
): ApplicationApiServices {
  const runtime = createApplicationRuntime({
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
  cleanups.push(() => runtime.close());
  return runtime.services;
}

async function webRequest(services: ApplicationApiServices) {
  const app = await createApp({
    ...services,
    authService: new AuthService(services.database.auth),
  });
  cleanups.push(() => app.close());
  const cookie = await registerReader(app, "contract-reader");
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  return createBrowserRequest(async <T>(path: string, init?: RequestInit): Promise<T> => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    if (init?.body) headers.set("content-type", "application/json");
    const response = await fetch(origin + path, { ...init, headers });
    if (!response.ok) {
      const error = (await response.json()) as { error: string; code?: string };
      throw new ApiError(error.error, response.status, error.code);
    }
    return response.status === 204 ? (undefined as T) : response.json();
  });
}

function desktopRequest(services: ApplicationApiServices): ApiRuntime["request"] {
  const application = new ApplicationApi(services);
  return async (operation, payload) => {
    try {
      return await application.invoke({ operation, payload });
    } catch (error) {
      const known = applicationError(error);
      if (known) throw new ApiError(known.message, known.status, known.code);
      throw error;
    }
  };
}

async function transportClient(transport: "web" | "desktop", services: ApplicationApiServices) {
  return createApiClient({
    request: transport === "web" ? await webRequest(services) : desktopRequest(services),
    subscribeReaderDataInvalidations: () => () => {},
    exportOpml: async () => {},
  });
}

describe("local application API", () => {
  it("preserves omitted folder fields, rejects undefined edits, and clears an explicit parent", async () => {
    const services = applicationServices();
    const application = new ApplicationApi(services);
    const parent = await application.invoke({
      operation: "createFolder",
      payload: { name: "Reading" },
    });
    const child = await application.invoke({
      operation: "createFolder",
      payload: { name: "News", parentId: parent.id },
    });

    await expect(
      application.invoke({
        operation: "updateFolder",
        payload: { id: child.id, input: { name: "Daily" } },
      }),
    ).resolves.toMatchObject({ name: "Daily", parentId: parent.id });
    await expect(
      application.invoke({
        operation: "updateFolder",
        payload: { id: child.id, input: { name: "Invalid", parentId: undefined } },
      }),
    ).rejects.toThrow();
    expect(services.database.folders.getFolder(1, child.id)).toMatchObject({
      name: "Daily",
      parentId: parent.id,
    });
    await expect(
      application.invoke({
        operation: "updateFolder",
        payload: { id: child.id, input: { parentId: null } },
      }),
    ).resolves.toMatchObject({ name: "Daily", parentId: null });
  });

  it("publishes committed management changes and leaves failed edits silent", async () => {
    const services = applicationServices();
    const { database } = services;
    const application = new ApplicationApi(services);
    const observedNames: string[][] = [];
    services.refreshService.subscribe(1, () => {
      observedNames.push(database.bootstrap.getBootstrap(1).folders.map(({ name }) => name));
    });
    const folder = await application.invoke({
      operation: "createFolder",
      payload: { name: "Reading" },
    });
    expect(observedNames).toEqual([["Reading"]]);
    await expect(
      application.invoke({
        operation: "updateFolder",
        payload: { id: folder.id, input: { parentId: folder.id } },
      }),
    ).rejects.toThrow();
    await application.invoke({ operation: "bootstrap" });
    expect(observedNames).toEqual([["Reading"]]);
    await application.invoke({
      operation: "updateFolder",
      payload: { id: folder.id, input: { name: "News" } },
    });
    await application.invoke({ operation: "deleteFolder", payload: { id: folder.id } });
    expect(observedNames).toEqual([["Reading"], ["News"], []]);
  });

  it("starts with no subscriptions and keeps the library empty on restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "feedfold-default-feed-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, "feedfold.db");
    for (const launch of ["first launch", "restart"]) {
      const runtime = createApplicationRuntime({
        servicePolicy: DESKTOP_POLICY,
        databasePath: path,
        configuration: RUNTIME_CONFIGURATION,
        credentialCipher: null,
      });
      try {
        const application = new ApplicationApi(runtime.services);
        expect((await application.invoke({ operation: "bootstrap" })).feeds, launch).toEqual([]);
      } finally {
        await runtime.close();
      }
    }
  });

  it("records local activity and exports subscriptions without signing in", async () => {
    const services = applicationServices();
    const { database } = services;
    const application = new ApplicationApi(services);

    expect(await application.invoke({ operation: "authConfig" })).toMatchObject({
      registrationAvailable: false,
      passkeysAvailable: false,
    });
    database.connection
      .prepare("UPDATE users SET last_active_at = '2000-01-01T00:00:00.000Z' WHERE id = 1")
      .run();
    await expect(application.invoke({ operation: "session" })).resolves.toEqual({
      user: { id: "local", username: "On this Mac", hasPassword: false },
    });
    expect(
      database.connection.prepare("SELECT last_active_at FROM users WHERE id = 1").pluck().get(),
    ).not.toBe("2000-01-01T00:00:00.000Z");

    await application.invoke({
      operation: "createFeed",
      payload: {
        sourceKind: "published",
        title: "Desktop feed",
        feedUrl: "https://example.test/feed.xml",
        paused: true,
      },
    });
    const opml = await application.invoke({ operation: "exportOpml" });
    expect(opml).toContain('xmlUrl="https://example.test/feed.xml"');
  });

  it.each(["web", "desktop"] as const)(
    "accepts the shared reading and management inputs through %s",
    async (transport) => {
      const services = applicationServices();
      const { database } = services;
      const client = await transportClient(transport, services);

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
      completeFeedRefresh(database.feeds, feed.id, {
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
      const source = createServer((_request, response) => {
        response.setHeader("Content-Type", "text/html");
        const titles = ["Alpha", "Beta", updated ? "Delta" : "Gamma"];
        response.end(
          `<!doctype html><title>Release updates</title><main><section aria-label="Releases">
          ${titles.map((title) => `<article><h2><a href="/${title}">${title}</a></h2><p>A release announcement.</p></article>`).join("")}
        </section></main>`,
        );
      });
      await new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve));
      cleanups.push(
        () =>
          new Promise<void>((resolve) => {
            source.closeAllConnections();
            source.close(() => resolve());
          }),
      );
      const sourceUrl = `http://127.0.0.1:${(source.address() as AddressInfo).port}/`;
      const services = applicationServices({
        servicePolicy: {
          ...DESKTOP_POLICY,
          quotas: { ...DESKTOP_POLICY.quotas, opmlFeedsPerImport: 1 },
        },
        webFeed: { allowPrivateNetworks: true, settleQuietMs: 100, settleTimeoutMs: 2_000 },
      });
      const client = await transportClient(transport, services);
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
      expect((await client.analyzeWebFeed(feed.id)).savedSelectionMatched).toBe(true);
      updated = true;
      await client.updateWebFeedSelection(feed.id, candidate.config);
      expect((await titles()).sort()).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
      await expect(client.analyzeWebFeed(999_999)).rejects.toMatchObject({ status: 404 });
      await expect(client.updateWebFeedSelection(999_999, candidate.config)).rejects.toMatchObject({
        status: 404,
      });
      const published = services.database.feeds.createFeed(1, {
        title: "Published feed",
        feedUrl: "https://example.test/feed.xml",
      });
      await expect(client.analyzeWebFeed(published.id)).rejects.toMatchObject({ status: 400 });
      await expect(
        client.updateWebFeedSelection(published.id, candidate.config),
      ).rejects.toMatchObject({ status: 400 });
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
