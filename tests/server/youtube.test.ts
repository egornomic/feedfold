import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import Sqlite from "better-sqlite3";
import { chromium } from "playwright-core";
import { Client, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { HIDE_SHORTS_RULE } from "../../src/client/features/onboarding/onboarding-state.js";
import { createApp } from "../../src/server/app.js";
import { youtubeMediaFromUrl } from "../../src/server/article-media.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import { youtubeConfiguration } from "../../src/server/features/youtube/config.js";
import { digest, YouTubeTokenCipher } from "../../src/server/features/youtube/crypto.js";
import { YouTubeService } from "../../src/server/features/youtube/service.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { migrateDatabase } from "../../src/server/migrations.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { DESKTOP_POLICY } from "../../src/server/service-policy.js";
import { inputs } from "../../src/shared/api/inputs.js";
import { completeFeedRefresh, youtubeUploads } from "../helpers/feeds.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
const first = { id: `UC${"a".repeat(22)}`, title: "First channel" };
const second = { id: `UC${"b".repeat(22)}`, title: "Second channel" };
const third = { id: `UC${"c".repeat(22)}`, title: "Third channel" };
const refreshToken = "test-refresh-token";
const url = (id: string) => `https://www.youtube.com/feeds/videos.xml?channel_id=${id}`;

describe("YouTube configuration", () => {
  it("loads local credentials or a complete secrets file without mixing their keys", () => {
    const directory = mkdtempSync(join(tmpdir(), "youtube-config-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const file = join(directory, "secrets.json");
    const key = randomBytes(32);
    const environment = {
      FEEDFOLD_YOUTUBE_CLIENT_ID: "local-client",
      FEEDFOLD_YOUTUBE_CLIENT_SECRET: "local-secret",
      FEEDFOLD_YOUTUBE_TOKEN_KEY: key.toString("base64"),
    };
    expect(youtubeConfiguration({}, undefined)).toBeUndefined();
    expect(youtubeConfiguration(environment, "http://localhost:45173")).toMatchObject({
      clientId: "local-client",
      clientSecret: "local-secret",
      encryptionKey: key,
      redirectUri: "http://localhost:45173/api/youtube/callback",
    });
    const fileEnvironment = { ...environment, FEEDFOLD_YOUTUBE_SECRETS_FILE: file };
    writeFileSync(
      file,
      JSON.stringify({
        clientId: "public-client",
        clientSecret: "public-secret",
        tokenKey: key.toString("base64"),
      }),
    );
    expect(youtubeConfiguration(fileEnvironment, "https://feedfold.com")).toMatchObject({
      clientId: "public-client",
      clientSecret: "public-secret",
      encryptionKey: key,
      redirectUri: "https://feedfold.com/api/youtube/callback",
    });
    writeFileSync(file, JSON.stringify({ clientId: "public-client" }));
    expect(() => youtubeConfiguration(fileEnvironment, "https://feedfold.com")).toThrow();
    writeFileSync(file, '{"clientSecret":"private-value",');
    expect(() => youtubeConfiguration(fileEnvironment, "https://feedfold.com")).toThrow();
  });
});

function setup(limit: number | null = null, origin = "http://localhost:45173") {
  const database = new AppDatabase(":memory:", 20, {
    ...DESKTOP_POLICY,
    maxFeedsPerAccount: limit,
  });
  cleanups.push(() => database.close());
  const key = randomBytes(32);
  const cipher = new YouTubeTokenCipher(key);
  const refresh = new FeedRefreshService(
    database.feeds,
    new DefaultFeedSourceLoader((task) => database.feeds.runOutbound(task), 1000),
  );
  const service = new YouTubeService(database, refresh, {
    clientId: "test-client",
    clientSecret: "test-secret",
    encryptionKey: key,
    redirectUri: `${origin}/api/youtube/callback`,
  });
  const connect = (userId: number) =>
    database.connection
      .prepare(
        `INSERT INTO youtube_connections (user_id, channel_id, channel_title, refresh_token, next_sync_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        first.id,
        first.title,
        cipher.encrypt(userId, refreshToken),
        new Date().toISOString(),
      );
  connect(1);
  return { database, service, cipher, connect };
}

describe("individual YouTube channels", () => {
  it("fills the first page with regular videos by default and keeps each reader's choice", async () => {
    const { database } = setup();
    const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
    await auth.register("videos", "reader-password");
    await auth.register("all-uploads", "reader-password");
    const feedUrl = url(first.id);
    const input = inputs.createFeed.parse({ sourceKind: "published", feedUrl });
    const feed = database.feeds.createFeed(1, input);
    const refresh = (...paths: string[]) =>
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: { title: first.title, siteUrl: null, articles: youtubeUploads(...paths) },
      });
    const titles = (userId: number) =>
      database.articles.listArticlePage(userId, { state: "all" }).articles.map((a) => a.title);
    const videos = Array.from({ length: 11 }, (_, i) => `video${i}`);
    refresh("shorts/one", "shorts/two", ...videos.map((name) => `watch?v=${name}`));
    expect(feed.includeShorts).toBe(false);
    expect(titles(1)).toEqual(videos.slice(0, 10));
    database.feeds.createFeed(2, { feedUrl, includeShorts: true });
    expect(titles(2)).toEqual(["one", "two", ...videos.slice(0, 8)]);

    database.feeds.updateFeed(1, feed.id, { includeShorts: true });
    refresh("shorts/three", "shorts/two", "shorts/one");
    expect(titles(1)).toEqual(["three", ...videos.slice(0, 10)]);
    const short = database.articles.listArticlePage(1, { state: "all" }).articles[0];
    if (!short) throw new Error("Missing new Short");
    database.articles.updateArticleState(1, short.id, { isSaved: true, isRead: true });
    database.feeds.updateFeed(1, feed.id, { includeShorts: false });
    refresh("shorts/four", "watch?v=latest", "shorts/three");
    expect(titles(1)).toEqual(["latest", "three", ...videos.slice(0, 10)]);
    expect(titles(2)).toContain("four");
    expect(database.articles.getArticle(1, short.id)).toMatchObject({
      isSaved: true,
      isRead: true,
    });
  });

  it("respects channel choices over setup and folder defaults while applying personal rules", () => {
    const { database, service } = setup();
    const folder = database.folders.createFolder(1, { name: "YouTube" });
    const setupRule = database.rules.createRule(1, HIDE_SHORTS_RULE);
    const feed = database.feeds.createFeed(1, {
      feedUrl: url(first.id),
      folderId: folder.id,
      includeShorts: true,
    });
    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: { title: first.title, siteUrl: null, articles: youtubeUploads("shorts/one") },
    });
    const visible = () => database.articles.listArticlePage(1, { state: "all" }).articles;
    expect(visible()).toHaveLength(1);
    service.createShortsRule(1);
    service.reconcile(1, [first]);
    expect(visible()).toHaveLength(1);
    expect(database.rules.listRules(1).map((rule) => rule.matchedCount)).toEqual([0, 0]);
    const { shortsDefault, ...personal } = HIDE_SHORTS_RULE;
    const rule = database.rules.createRule(1, personal);
    expect(visible()).toHaveLength(0);
    database.rules.deleteRule(1, rule.id);
    expect(visible()).toHaveLength(1);
    database.rules.updateRule(1, setupRule.id, { feedId: feed.id });
    expect(visible()).toHaveLength(0);
  });
});

describe("YouTube subscription sync", () => {
  it("uses the connection's Shorts choice without changing the default for OPML imports", () => {
    const { database, service } = setup();
    database.rules.createRule(1, HIDE_SHORTS_RULE);
    service.reconcile(1, [first]);
    const [synced] = database.feeds.listFeeds(1);
    if (!synced) throw new Error("Missing synced feed");
    database.feeds.updateFeed(1, synced.id, { title: "Renamed channel" });
    const imported = database.feeds.createFeed(1, {
      feedUrl: url(second.id),
      importedFrom: "opml",
    });
    for (const feed of [synced, imported]) {
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: feed.title,
          siteUrl: null,
          articles: youtubeUploads(`shorts/clip${feed.id}`),
        },
      });
    }
    const visible = () => database.articles.listArticlePage(1, { state: "all" }).articles;
    expect(visible().map((article) => article.feedId)).toEqual([synced.id]);
    service.createShortsRule(1);
    expect(visible()).toHaveLength(0);
  });

  it("hides Shorts only in the YouTube folder without creating duplicate rules", () => {
    const { database, service } = setup();
    service.reconcile(1, [first]);
    const feed = database.feeds.listFeeds(1)[0];
    if (!feed) throw new Error("Missing synced feed");
    const outside = database.feeds.createFeed(1, { feedUrl: "https://example.com/feed" });
    for (const feedId of [feed.id, outside.id]) {
      completeFeedRefresh(database.feeds, feedId, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: "Videos",
          siteUrl: null,
          articles: youtubeUploads(`shorts/short123${feedId}`, `watch?v=video123${feedId}`),
        },
      });
    }
    expect(database.articles.listArticlePage(1, { state: "all" }).articles).toHaveLength(4);
    service.createShortsRule(1);
    service.createShortsRule(1);
    const rules = database.rules.listRules(1);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ folderId: feed.folderId, action: "hide", matchedCount: 1 });
    const visible = database.articles.listArticlePage(1, { state: "all" }).articles;
    expect(visible).toHaveLength(3);
    expect(visible.filter((article) => article.media?.type === "short")).toHaveLength(1);
    expect(visible.filter((article) => article.media?.type === "video")).toHaveLength(2);
  });

  it.each([false, true])(
    "carries the Shorts preference %s through authorization without creating a rule early",
    async (filterShorts) => {
      const { database, service } = setup();
      const auth = new AuthService(database.auth, 20);
      const session = await auth.register("shorts-reader", "test-password-long");
      if (!session) throw new Error("Registration failed");
      const authorization = new URL(service.authorize(1, session.token, filterShorts));
      const state = authorization.searchParams.get("state") as string;
      expect(service.consumeState(1, session.token, state).filterShorts).toBe(filterShorts);
      expect(database.rules.listRules(1)).toHaveLength(0);
      expect(database.bootstrap.getBootstrap(1).folders).toHaveLength(0);
    },
  );

  it("keeps an existing login when returning from another site after starting YouTube connect", async () => {
    const { database, service } = setup();
    database.connection.prepare("DELETE FROM youtube_connections").run();
    const auth = new AuthService(database.auth, 20, { registrationMode: "open" });
    const session = await auth.register("oauth-reader", "test-password-long");
    if (!session) throw new Error("Registration failed");
    const services = createApplicationServices({ database, credentialCipher: null });
    const app = await createApp({ ...services, authService: auth, youtubeService: service });
    const provider = createServer((_request, response) => {
      response.setHeader("Content-Type", "text/html");
      response.end("<html><body>OAuth provider</body></html>");
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const browser = await chromium.launch({ headless: true });
    try {
      const origin = await app.listen({ host: "0.0.0.0", port: 0 });
      const local = origin.replace("0.0.0.0", "127.0.0.1");
      const external = `http://localhost:${(provider.address() as AddressInfo).port}`;
      const context = await browser.newContext();
      await context.addCookies([
        {
          name: "feedfold_session",
          value: session.token,
          url: local,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const page = await context.newPage();
      await page.goto(`${local}/health`);
      const authorization = await page.evaluate(async () => {
        const response = await fetch("/api/youtube/connect", { method: "POST" });
        return response.json() as Promise<{ url: string }>;
      });
      const state = new URL(authorization.url).searchParams.get("state");
      await page.goto(`${external}/health`);
      const responsePromise = page.waitForResponse((response) =>
        response.url().includes("/api/youtube/callback"),
      );
      await page.evaluate((url) => {
        window.location.href = url;
      }, `${local}/api/youtube/callback?state=${state}&error=access_denied`);
      const response = await responsePromise;
      expect(response.status()).toBe(303);
      expect(response.headers().location).toBe("/settings/feeds?youtube=cancelled");
      expect(auth.userForToken(session.token)?.id).toBe(session.user.id);
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) =>
        provider.close((error) => (error ? reject(error) : resolve())),
      );
      await app.close();
      await services.refreshService.stop();
      await services.extractionQueue.stop();
    }
  });

  it("adds channels once, adopts matching feeds, preserves organization, and removes unsubscribed feeds", () => {
    const { database, service } = setup();
    const folder = database.folders.createFolder(1, { name: "Learning" });
    const manual = database.feeds.createFeed(1, {
      feedUrl: url(first.id),
      title: "My channel name",
      folderId: folder.id,
    });
    const unrelated = database.feeds.createFeed(1, { feedUrl: "https://example.com/feed" });
    service.reconcile(1, [first, second]);
    service.reconcile(1, [first, second]);
    expect(database.feeds.listFeeds(1)).toHaveLength(3);
    expect(database.feeds.getFeed(1, manual.id)).toMatchObject({
      title: "My channel name",
      folderId: folder.id,
    });
    expect(service.status(1)).toMatchObject({ connected: true, feedCount: 2, error: null });
    const nextSync = Date.parse(service.status(1).nextSyncAt as string);
    expect(nextSync - Date.now()).toBeGreaterThan(23 * 60 * 60_000);
    expect(nextSync - Date.now()).toBeLessThanOrEqual(24 * 60 * 60_000);
    service.reconcile(1, [second]);
    expect(database.feeds.getFeed(1, manual.id)).toBeNull();
    expect(database.feeds.getFeed(1, unrelated.id)).not.toBeNull();
    service.reconcile(1, []);
    expect(service.status(1).feedCount).toBe(0);
    expect(database.feeds.listFeeds(1)).toHaveLength(1);
  });

  it("rolls back removals and additions together when the account limit would be exceeded", () => {
    const { database, service } = setup(2);
    service.reconcile(1, [first]);
    database.feeds.createFeed(1, { feedUrl: "https://example.com/feed" });
    const before = database.feeds.listFeeds(1);
    const lastSync = service.status(1).lastSyncAt;
    expect(() => service.reconcile(1, [second, third])).toThrow("2-feed account limit");
    expect(database.feeds.listFeeds(1)).toEqual(before);
    expect(service.status(1).lastSyncAt).toBe(lastSync);
    expect(service.status(1).feedCount).toBe(1);
    service.reconcile(1, [second]);
    expect(database.feeds.listFeeds(1).map((feed) => feed.feedUrl)).toContain(url(second.id));
  });

  it("removes one account's subscription without affecting another reader following the same channel", () => {
    const { database, service, connect } = setup();
    database.connection
      .prepare(
        "INSERT INTO users (id, username, password_hash, enabled, created_at, updated_at, public_id) VALUES (2, 'other', '', 1, '', '', 'other-public')",
      )
      .run();
    connect(2);
    service.reconcile(1, [first]);
    service.reconcile(2, [first]);
    service.reconcile(1, []);
    expect(database.feeds.listFeeds(1)).toHaveLength(0);
    expect(database.feeds.listFeeds(2)).toHaveLength(1);
    expect(service.status(2).feedCount).toBe(1);
  });

  it("keeps a synced channel tied to its original source while allowing renaming", () => {
    const { database, service } = setup();
    service.reconcile(1, [first]);
    const feed = database.feeds.listFeeds(1)[0];
    if (!feed) throw new Error("Feed missing");
    expect(() =>
      database.feeds.updateFeed(1, feed.id, { feedUrl: "https://example.com/different-feed" }),
    ).toThrow("synced YouTube feed");
    expect(database.feeds.updateFeed(1, feed.id, { title: "My channel" })?.title).toBe(
      "My channel",
    );
    service.reconcile(1, []);
    expect(database.feeds.listFeeds(1)).toHaveLength(0);
  });

  it("requires an active connection before adding any feeds", () => {
    const { database, service } = setup();
    database.connection.prepare("DELETE FROM youtube_connections WHERE user_id = 1").run();
    expect(() => service.reconcile(1, [first])).toThrow("Connect YouTube first");
    expect(database.feeds.listFeeds(1)).toHaveLength(0);
  });

  it("decrypts tokens only for their owner and rejects modified tokens", () => {
    const { cipher } = setup();
    const encrypted = cipher.encrypt(1, "private-google-token");
    expect(cipher.decrypt(1, encrypted)).toBe("private-google-token");
    expect(() => cipher.decrypt(2, encrypted)).toThrow();
    const modified = Buffer.from(encrypted, "base64");
    modified[modified.length - 1] = (modified[modified.length - 1] ?? 0) ^ 1;
    expect(() => cipher.decrypt(1, modified.toString("base64"))).toThrow();
  });

  it("binds authorization to its account and login session and accepts each callback only once", async () => {
    const { database, service } = setup();
    const auth = new AuthService(database.auth, 20);
    const session = await auth.register("youtube-reader", "test-password-long");
    if (!session) throw new Error("Registration failed");
    // The authorized user id comes from the same session lookup used by HTTP authentication.
    const user = auth.userForToken(session.token);
    if (!user) throw new Error("Session not found");
    const authorization = new URL(service.authorize(user.id, session.token));
    const state = authorization.searchParams.get("state") as string;
    expect(authorization.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/youtube.readonly",
    );
    expect(() => service.consumeState(user.id + 1, session.token, state)).toThrow("expired");
    expect(() => service.consumeState(user.id, "another-session", state)).toThrow("expired");
    const { verifier, filterShorts } = service.consumeState(user.id, session.token, state);
    expect(filterShorts).toBe(false);
    expect(digest(verifier)).toBe(authorization.searchParams.get("code_challenge"));
    expect(() => service.consumeState(user.id, session.token, state)).toThrow("expired");
    const expired = new URL(service.authorize(user.id, session.token));
    database.connection.prepare("UPDATE youtube_oauth_states SET expires_at = '2000-01-01'").run();
    expect(() =>
      service.consumeState(user.id, session.token, expired.searchParams.get("state") as string),
    ).toThrow("expired");
  });
});

describe("YouTube data retention", () => {
  beforeAll(async () => {
    // Send revocation requests to a local provider for this suite only.
    const provider = createServer(async (request, response) => {
      const body = new URLSearchParams(await text(request));
      if (
        request.method === "POST" &&
        request.url === "/revoke" &&
        body.get("token") === refreshToken
      ) {
        response.end("{}");
      } else {
        response.writeHead(400).end(JSON.stringify({ error: "invalid_request" }));
      }
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const previous = getGlobalDispatcher();
    const client = new Client(`http://127.0.0.1:${(provider.address() as AddressInfo).port}`);
    setGlobalDispatcher(client);
    return async () => {
      setGlobalDispatcher(previous);
      await client.close();
      await provider[Symbol.asyncDispose]();
    };
  });

  it("keeps the connection, feeds and Shorts rule when revocation fails", async () => {
    const { database, service, cipher } = setup();
    service.reconcile(1, [first]);
    service.createShortsRule(1);
    const feeds = database.feeds.listFeeds(1);
    const rules = database.rules.listRules(1);
    database.connection
      .prepare("UPDATE youtube_connections SET refresh_token = ? WHERE user_id = 1")
      .run(cipher.encrypt(1, "rejected-token"));

    await expect(service.disconnect(1, true)).rejects.toMatchObject({ status: 502 });
    expect(service.status(1)).toMatchObject({ connected: true, feedCount: 1 });
    expect(database.feeds.listFeeds(1)).toEqual(feeds);
    expect(database.rules.listRules(1)).toEqual(rules);
  });

  it("migrates existing generated-rule ownership without claiming personal rules", async () => {
    const { database, service, connect } = setup();
    service.reconcile(1, [first]);
    service.createShortsRule(1);
    const generated = database.rules.listRules(1)[0];
    if (!generated) throw new Error("Missing generated rule");
    const personal = database.rules.createRule(1, {
      name: "My own filter",
      conditions: [{ field: "title", pattern: "advertisement" }],
      conditionOperator: "and",
      action: "hide",
    });
    database.connection.exec(`
      ALTER TABLE rules DROP COLUMN youtube_generated;
      ALTER TABLE youtube_connections ADD COLUMN shorts_rule_id INTEGER REFERENCES rules(id) ON DELETE SET NULL;
      DELETE FROM migrations WHERE version = 52;
    `);
    database.connection
      .prepare("UPDATE youtube_connections SET shorts_rule_id = ? WHERE user_id = 1")
      .run(generated.id);
    migrateDatabase(database.connection, 20);
    await service.disconnect(1, false);
    connect(1);
    service.reconcile(1, [first]);
    await service.disconnect(1, true);
    expect(database.rules.listRules(1).map((rule) => rule.id)).toEqual([personal.id]);
    expect(database.connection.pragma("foreign_key_check")).toEqual([]);
  });

  it("removes the generated Shorts rule when a connection ends so reconnect can include Shorts", async () => {
    const { database, service, connect } = setup();
    service.reconcile(1, [first]);
    service.createShortsRule(1);
    const generated = database.rules.listRules(1)[0];
    if (!generated) throw new Error("Missing Shorts rule");
    database.rules.updateRule(1, generated.id, { name: "My video filter", enabled: false });
    const personal = database.rules.createRule(1, {
      name: "My own filter",
      conditions: [{ field: "title", pattern: "advertisement" }],
      conditionOperator: "and",
      action: "hide",
    });
    await service.disconnect(1, true);
    expect(database.rules.listRules(1).map((rule) => rule.id)).toEqual([personal.id]);
    connect(1);
    service.reconcile(1, [first]);
    expect(database.rules.listRules(1).map((rule) => rule.id)).toEqual([personal.id]);
    service.createShortsRule(1);
    expect(database.rules.listRules(1)).toHaveLength(2);
  });

  it("preserves a pre-existing Shorts rule that the user created", async () => {
    const { database, service } = setup();
    service.reconcile(1, [first]);
    const folder = database.bootstrap.getBootstrap(1).folders[0];
    if (!folder) throw new Error("Missing YouTube folder");
    const personal = database.rules.createRule(1, {
      name: "My Shorts filter",
      folderId: folder.id,
      conditions: [{ field: "media", pattern: "short" }],
      conditionOperator: "and",
      action: "hide",
    });
    service.createShortsRule(1);
    await service.disconnect(1, true);
    expect(database.rules.listRules(1).map((rule) => rule.id)).toEqual([personal.id]);
  });

  it("can end a connection after the user manually deletes its Shorts rule", async () => {
    const { database, service } = setup();
    expect(service.status(1).connected).toBe(true);
    service.createShortsRule(1);
    const rule = database.rules.listRules(1)[0];
    if (!rule) throw new Error("Missing Shorts rule");
    database.rules.deleteRule(1, rule.id);
    await service.disconnect(1, true);
    expect(service.status(1).connected).toBe(false);
    expect(database.rules.listRules(1)).toHaveLength(0);
  });

  it.each([false, true])(
    "disconnects with removeFeeds=%s while respecting the channel choice",
    async (removeFeeds) => {
      const { database, service, connect } = setup();
      service.reconcile(1, [first]);
      service.createShortsRule(1);
      const feed = database.feeds.listFeeds(1)[0];
      if (!feed) throw new Error("Missing synced feed");
      const ordinary = database.feeds.createFeed(1, { feedUrl: "https://example.com/feed" });
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: "Videos",
          siteUrl: null,
          articles: [
            {
              externalId: "video123",
              title: "Saved video",
              url: "https://www.youtube.com/watch?v=video123",
              author: null,
              publishedAt: null,
              summary: "",
              imageUrl: null,
              feedContentHtml: null,
              media: youtubeMediaFromUrl("https://www.youtube.com/watch?v=video123"),
            },
          ],
        },
      });
      const article = database.articles.listArticlePage(1, { state: "all" }).articles[0];
      if (!article) throw new Error("Missing video");
      database.articles.updateArticleState(1, article.id, { isRead: true, isSaved: true });
      const articles = database.articles.listArticlePage(1, { state: "all" }).articles;
      const rules = database.rules.listRules(1);
      await service.disconnect(1, removeFeeds);
      expect(service.status(1)).toMatchObject({ connected: false, feedCount: 0 });
      expect(database.feeds.getFeed(1, ordinary.id)).not.toBeNull();
      if (removeFeeds) {
        expect(database.feeds.getFeed(1, feed.id)).toBeNull();
        expect(database.articles.listArticlePage(1, { state: "all" }).articles).toEqual([]);
        expect(database.rules.listRules(1)).toEqual([]);
      } else {
        expect(database.feeds.getFeed(1, feed.id)).not.toBeNull();
        expect(database.articles.listArticlePage(1, { state: "all" }).articles).toEqual(articles);
        expect(database.rules.listRules(1)).toEqual(rules);
        expect(
          database.feeds.updateFeed(1, feed.id, { feedUrl: "https://example.com/kept-channel" }),
        ).not.toBeNull();
        database.feeds.updateFeed(1, feed.id, { feedUrl: url(first.id) });
        connect(1);
        service.reconcile(1, [first]);
        expect(database.feeds.listFeeds(1)).toHaveLength(2);
        expect(database.articles.listArticlePage(1, { state: "all" }).articles).toEqual(articles);
      }
      expect(database.connection.pragma("foreign_key_check")).toEqual([]);
    },
  );

  it.each([false, true])(
    "removes retained generated Shorts filters after reconnecting with filterShorts=%s",
    async (filterShorts) => {
      const { database, service, connect } = setup();
      service.reconcile(1, [first]);
      service.createShortsRule(1);
      const personal = database.rules.createRule(1, {
        name: "My own filter",
        conditions: [{ field: "title", pattern: "advertisement" }],
        conditionOperator: "and",
        action: "hide",
      });
      const retained = database.rules.listRules(1);
      await service.disconnect(1, false);
      expect(database.rules.listRules(1)).toEqual(retained);
      connect(1);
      service.reconcile(1, [first]);
      if (filterShorts) service.createShortsRule(1);
      expect(database.rules.listRules(1)).toEqual(retained);
      await service.disconnect(1, true);
      expect(database.rules.listRules(1).map((rule) => rule.id)).toEqual([personal.id]);
    },
  );

  it.each([0, 1])(
    "retains stale connections and feeds for enabled=%s accounts",
    async (enabled) => {
      const { database, service } = setup();
      service.reconcile(1, [first]);
      service.createShortsRule(1);
      database.connection.prepare("UPDATE users SET enabled = ? WHERE id = 1").run(enabled);
      database.connection
        .prepare(
          "UPDATE youtube_connections SET last_sync_at = '2000-01-01', refresh_token = 'unreadable-token', next_sync_at = '2000-01-01'",
        )
        .run();
      const feeds = database.feeds.listFeeds(1);
      const rules = database.rules.listRules(1);
      service.start();
      await service.stop();
      expect(service.status(1)).toMatchObject({
        connected: true,
        feedCount: 1,
        lastSyncAt: "2000-01-01",
      });
      expect(database.feeds.listFeeds(1)).toEqual(feeds);
      expect(database.rules.listRules(1)).toEqual(rules);
      if (enabled) expect(service.status(1).error).toContain("Try again later");
    },
  );
});

describe("YouTube backup privacy", () => {
  it("restores a saved video without the synced subscription or unrelated publisher cache", async () => {
    const { database, service } = setup();
    const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
    const owner = await auth.register("collector", "reader-password");
    const neighbor = await auth.register("neighbor", "reader-password");
    if (!owner || !neighbor) throw new Error("Missing reader");
    service.reconcile(owner.user.id, [first]);
    const [synced] = database.feeds.listFeeds(owner.user.id);
    if (!synced) throw new Error("Missing synced channel");
    const paused = database.feeds.createFeed(neighbor.user.id, {
      feedUrl: synced.feedUrl,
      paused: true,
    });
    expect(() =>
      database.connection
        .prepare("INSERT INTO youtube_feeds (user_id,channel_id,feed_id) VALUES (?,?,?)")
        .run(owner.user.id, second.id, paused.id),
    ).toThrow("FOREIGN KEY");
    completeFeedRefresh(database.feeds, synced.id, {
      httpStatus: 200,
      etag: '"old"',
      parsed: {
        title: "Channel",
        siteUrl: null,
        articles: ["Archive", "Discard"].map((title) => ({
          title,
          externalId: title,
          url: `https://www.youtube.com/watch?v=${title}`,
          author: null,
          publishedAt: null,
          summary: "",
          imageUrl: null,
          feedContentHtml: `<p>${title}</p>`,
        })),
      },
    });
    const [video] = database.articles.listArticlePage(owner.user.id, {
      state: "all",
      search: "Archive",
    }).articles;
    if (!video) throw new Error("Missing video");
    database.articles.updateArticleState(owner.user.id, video.id, { isRead: true, isSaved: true });

    const directory = mkdtempSync(join(tmpdir(), "feedfold-synced-backup-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "restore.db");
    await database.connection.backup(path);
    const snapshot = new Sqlite(path);
    try {
      snapshot.exec(
        readFileSync(new URL("../../scripts/sanitize-youtube-backup.sql", import.meta.url), "utf8"),
      );
      expect(snapshot.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(snapshot.pragma("foreign_key_check")).toEqual([]);
      expect(snapshot.prepare("SELECT title FROM articles").pluck().all()).toEqual(["Archive"]);
      expect(snapshot.prepare("SELECT rowid FROM article_search").pluck().all()).toEqual([
        video.id,
      ]);
    } finally {
      snapshot.close();
    }
    const restored = new AppDatabase(path);
    try {
      expect(restored.feeds.listFeeds(owner.user.id)).toEqual([]);
      expect(
        restored.articles.listArticlePage(owner.user.id, { state: "saved" }).articles,
      ).toMatchObject([
        {
          id: video.id,
          feedId: null,
          feedTitle: synced.title,
          isSaved: true,
          isRead: true,
        },
      ]);
      expect(restored.articles.getArticle(owner.user.id, video.id)?.feedContentHtml).toBe(
        "<p>Archive</p>",
      );
      expect(restored.articles.getArticle(neighbor.user.id, video.id)).toBeNull();
      expect(restored.feeds.getFeed(neighbor.user.id, paused.id)?.paused).toBe(true);
      expect(restored.feeds.getRefreshCandidates([paused.id])).toMatchObject([{ etag: null }]);
      expect(database.feeds.getRefreshCandidates([synced.id])).toMatchObject([{ etag: '"old"' }]);
      expect(service.status(owner.user.id).connected).toBe(true);
    } finally {
      restored.close();
    }
  });

  it("restores account login and ordinary feeds but cannot restore Google connections or synced subscriptions", async () => {
    const { database, service } = setup();
    const auth = new AuthService(database.auth, 20);
    const session = await auth.register("backup-reader", "backup-reader-password");
    if (!session) throw new Error("Registration failed");
    const ordinary = database.feeds.createFeed(1, { feedUrl: "https://example.com/feed" });
    service.reconcile(1, [first]);
    const snapshot = new Sqlite(database.connection.serialize());
    try {
      snapshot.exec(
        readFileSync(new URL("../../scripts/sanitize-youtube-backup.sql", import.meta.url), "utf8"),
      );
      expect(snapshot.prepare("SELECT * FROM youtube_connections").all()).toHaveLength(0);
      expect(snapshot.prepare("SELECT * FROM youtube_feeds").all()).toHaveLength(0);
      expect(snapshot.prepare("SELECT id FROM feeds").all()).toEqual([{ id: ordinary.id }]);
      expect(snapshot.prepare("SELECT id FROM feed_sources").all()).toHaveLength(1);
      expect(snapshot.pragma("foreign_key_check")).toEqual([]);
      expect(database.feeds.listFeeds(1)).toHaveLength(2);
      expect(service.status(1).connected).toBe(true);
      const directory = mkdtempSync(join(tmpdir(), "feedfold-recovery-"));
      const path = join(directory, "feedfold.db");
      writeFileSync(path, snapshot.serialize());
      const restored = new AppDatabase(path);
      try {
        const restoredAuth = new AuthService(restored.auth, 20);
        expect(await restoredAuth.login("backup-reader", "wrong-password")).toBeNull();
        expect(await restoredAuth.login("backup-reader", "backup-reader-password")).toMatchObject({
          user: { publicId: session.user.publicId },
        });
        expect(restored.feeds.listFeeds(1)).toEqual([ordinary]);
        expect(restored.settings.getSettings(1)).toEqual(database.settings.getSettings(1));
      } finally {
        restored.close();
        rmSync(directory, { recursive: true, force: true });
      }
    } finally {
      snapshot.close();
    }
  });
});

describe("YouTube HTTP account boundaries", () => {
  it("deletes the local account and imported feeds when Google access cannot be revoked", async () => {
    const { database, service } = setup();
    const auth = new AuthService(database.auth, 20);
    const session = await auth.register("deleting-reader", "test-password-long");
    if (!session) throw new Error("Registration failed");
    service.reconcile(1, [first]);
    database.connection
      .prepare("UPDATE youtube_connections SET refresh_token = 'corrupted-token'")
      .run();
    const services = createApplicationServices({ database, credentialCipher: null });
    const app = await createApp({ ...services, authService: auth, youtubeService: service });
    const cookie = auth.sessionCookie(session.token, false).split(";", 1)[0];
    try {
      const response = await app.inject({
        method: "DELETE",
        url: "/api/auth/account",
        headers: { cookie },
      });
      expect(response.statusCode).toBe(204);
      expect(auth.userForToken(session.token)).toBeNull();
      expect(service.status(1)).toMatchObject({ connected: false, feedCount: 0 });
      expect(database.feeds.listFeeds(1)).toHaveLength(0);
      expect(database.connection.pragma("foreign_key_check")).toEqual([]);
    } finally {
      await app.close();
      await services.refreshService.stop();
      await services.extractionQueue.stop();
      await services.webFeedService.close();
    }
  });

  it.each(["http://localhost:45173", "https://feedfold.com"])(
    "protects account boundaries and handles OAuth returns for %s",
    async (origin) => {
      const { database, service } = setup(null, origin);
      database.connection
        .prepare("UPDATE youtube_connections SET next_sync_at = '2100-01-01'")
        .run();
      const auth = new AuthService(database.auth, 20, { maxAccounts: 2, registrationMode: "open" });
      const firstSession = await auth.register("first-reader", "test-password-long");
      const secondSession = await auth.register("second-reader", "test-password-long");
      if (!firstSession || !secondSession) throw new Error("Registration failed");
      database.connection.prepare("UPDATE sessions SET recent_auth_at = '2000-01-01'").run();
      const services = createApplicationServices({ database, credentialCipher: null });
      const app = await createApp({
        ...services,
        authService: auth,
        youtubeService: service,
        publicOrigin: origin,
      });
      const cookie = auth.sessionCookie(firstSession.token, false).split(";", 1)[0];
      const otherCookie = auth.sessionCookie(secondSession.token, false).split(";", 1)[0];
      try {
        expect((await app.inject({ url: "/api/youtube" })).statusCode).toBe(401);
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/youtube/connect",
              headers: { cookie, origin: "https://another-site.example" },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              url: "/api/youtube",
              headers: { cookie, "x-feedfold-account": secondSession.user.id },
            })
          ).statusCode,
        ).toBe(401);
        const response = await app.inject({
          method: "POST",
          url: "/api/youtube/connect",
          headers: { cookie, origin },
        });
        expect(response.statusCode).toBe(200);
        const authorization = new URL(response.json<{ url: string }>().url);
        expect(authorization.searchParams.get("redirect_uri")).toBe(
          `${origin}/api/youtube/callback`,
        );
        const state = authorization.searchParams.get("state");
        const otherCallback = await app.inject({
          url: `/api/youtube/callback?state=${state}&error=access_denied`,
          headers: { cookie: otherCookie },
        });
        expect(otherCallback.headers.location).toBe("/settings/feeds?youtube=failed");
        const cancelled = await app.inject({
          url: `/api/youtube/callback?state=${state}&error=access_denied`,
          headers: { cookie },
        });
        expect(cancelled.headers.location).toBe("/settings/feeds?youtube=cancelled");
        expect(cancelled.headers["referrer-policy"]).toBe("no-referrer");
        expect(cancelled.headers["cache-control"]).toBe("no-store");
        const replayed = await app.inject({
          url: `/api/youtube/callback?state=${state}&error=access_denied`,
          headers: { cookie },
        });
        expect(replayed.headers.location).toBe("/settings/feeds?youtube=failed");

        let pendingState: string | null = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          const allowed = await app.inject({
            method: "POST",
            url: "/api/youtube/connect",
            headers: { cookie, origin },
          });
          expect(allowed.statusCode).toBe(200);
          pendingState = new URL(allowed.json<{ url: string }>().url).searchParams.get("state");
        }
        const newSession = await auth.login("first-reader", "test-password-long");
        if (!newSession) throw new Error("Login failed");
        const throttled = await app.inject({
          method: "POST",
          url: "/api/youtube/connect",
          headers: {
            cookie: auth.sessionCookie(newSession.token, false).split(";", 1)[0],
            origin,
          },
        });
        expect(throttled.statusCode).toBe(429);
        expect(Number(throttled.headers["retry-after"])).toBeGreaterThan(0);
        expect(Number(throttled.headers["retry-after"])).toBeLessThanOrEqual(600);
        const otherConnect = await app.inject({
          method: "POST",
          url: "/api/youtube/connect",
          headers: { cookie: otherCookie, origin },
        });
        expect(otherConnect.statusCode).toBe(200);
        const pendingCallback = await app.inject({
          url: `/api/youtube/callback?state=${pendingState}&error=access_denied`,
          headers: { cookie },
        });
        expect(pendingCallback.headers.location).toBe("/settings/feeds?youtube=cancelled");
        database.connection.prepare("UPDATE auth_rate_limits SET reset_at = 0").run();
        const afterCooldown = await app.inject({
          method: "POST",
          url: "/api/youtube/connect",
          headers: { cookie, origin },
        });
        expect(afterCooldown.statusCode).toBe(200);
        const missingChoice = await app.inject({
          method: "DELETE",
          url: "/api/youtube",
          headers: { cookie: otherCookie, origin },
        });
        expect(missingChoice.statusCode).toBe(400);
        const disconnected = await app.inject({
          method: "DELETE",
          url: "/api/youtube",
          headers: { cookie: otherCookie, origin },
          payload: { removeFeeds: true },
        });
        expect(disconnected.statusCode).toBe(204);
      } finally {
        await app.close();
        await services.refreshService.stop();
        await services.extractionQueue.stop();
        await services.webFeedService.close();
      }
    },
  );
});
