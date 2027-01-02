import { createHash, randomBytes } from "node:crypto";
import { text } from "node:stream/consumers";
import { expect, it } from "vitest";
import { createTestApp } from "../helpers/app.js";
import { afterTest, temporaryPath } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";
import { createTestYouTube } from "../helpers/youtube.js";
import { startYouTubeProvider } from "../helpers/youtube-provider.js";

const scope = "https://www.googleapis.com/auth/youtube.readonly";
const readerChannel = { id: `UC${"r".repeat(22)}`, snippet: { title: "Reader channel" } };

async function openReader() {
  const database = openTestDatabase(":memory:");
  const { app, youtube, close } = await createTestApp(database, createTestAuth(database), {
    youtubeOrigin: "http://localhost",
  });
  afterTest(close);
  if (!youtube) throw new Error("Missing YouTube service");
  const headers = { cookie: await registerReader(app) };
  async function authorize(filterShorts = false) {
    const response = await app.inject({
      method: "POST",
      url: "/api/youtube/connect",
      headers,
      payload: { filterShorts },
    });
    expect(response.statusCode).toBe(200);
    const request = new URL(response.json<{ url: string }>().url);
    const state = request.searchParams.get("state");
    if (!state) throw new Error("Missing authorization state");
    return {
      request,
      complete: async () =>
        app.inject({ url: `/api/youtube/callback?state=${state}&code=approved`, headers }),
    };
  }
  return { database, app, headers, authorize, ...youtube };
}

it.each([false, true])(
  "applies the Shorts choice %s only after the reader authorizes the connection",
  async (filterShorts) => {
    const { app, headers, authorize } = await openReader();
    const read = async (url: string) => (await app.inject({ url, headers })).json<unknown>();
    const { request, complete } = await authorize(filterShorts);
    expect(request.searchParams.get("scope")).toBe(scope);
    expect(request.searchParams.get("code_challenge_method")).toBe("S256");
    expect(await read("/api/rules")).toEqual({ rules: [] });
    expect(await read("/api/bootstrap")).toMatchObject({ folders: [], feeds: [] });
    const close = await startYouTubeProvider(async (incoming, response) => {
      if (incoming.url === "/token") {
        const form = new URLSearchParams(await text(incoming));
        const verifier = form.get("code_verifier");
        if (
          !verifier ||
          createHash("sha256").update(verifier).digest("base64url") !==
            request.searchParams.get("code_challenge")
        ) {
          response.writeHead(400).end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        response.end(JSON.stringify({ access_token: "access", refresh_token: "refresh", scope }));
      } else if (incoming.url?.startsWith("/youtube/v3/channels?")) {
        response.end(JSON.stringify({ items: [readerChannel] }));
      } else if (incoming.url?.startsWith("/youtube/v3/subscriptions?")) {
        const secondPage = new URL(incoming.url, "http://localhost").searchParams.get("pageToken");
        const science = {
          snippet: { title: "Science", resourceId: { channelId: "UCsXVk37bltHxD1rDPwtNM8Q" } },
        };
        const math = {
          snippet: { title: "Math", resourceId: { channelId: "UCYO_jab_esuFRV4b17AJtAw" } },
        };
        // A channel can appear on both pages when the list changes during pagination.
        response.end(
          JSON.stringify(
            secondPage
              ? { items: [science, math] }
              : { items: [science], nextPageToken: "page-two" },
          ),
        );
      } else {
        response.writeHead(404).end();
      }
    });
    afterTest(close);
    expect((await complete()).headers.location).toBe("/settings/feeds?youtube=connected");
    expect(await read("/api/youtube")).toMatchObject({ connected: true, feedCount: 2 });
    expect(await read("/api/bootstrap")).toMatchObject({
      feeds: [{ title: "Math" }, { title: "Science" }],
    });
    expect(await read("/api/rules")).toMatchObject({
      rules: filterShorts
        ? [{ action: "hide", enabled: true, conditions: [{ field: "media", pattern: "short" }] }]
        : [],
    });
    expect((await complete()).headers.location).toBe("/settings/feeds?youtube=failed");
  },
);

it.each(["authorization", "sync", "sync failure", "disconnect"] as const)(
  "preserves a replacement connection after a late YouTube %s",
  async (operation) => {
    const { database, app, headers, authorize, service, connect } = await openReader();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const closeProvider = await startYouTubeProvider(async (request, response) => {
      response.setHeader("Content-Type", "application/json");
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (path === "/token") {
        response.end(
          JSON.stringify({
            access_token: "access",
            refresh_token: "previous",
            scope,
          }),
        );
      } else if (path === "/youtube/v3/channels") {
        if (operation === "authorization") {
          started.resolve();
          await release.promise;
        }
        response.end(JSON.stringify({ items: [readerChannel] }));
      } else if (path === "/youtube/v3/subscriptions" || path === "/revoke") {
        started.resolve();
        await release.promise;
        // The previous account had no subscriptions.
        if (operation === "sync failure") response.writeHead(503);
        response.end(JSON.stringify({ items: [] }));
      } else {
        response.writeHead(404).end();
      }
    });
    afterTest(async () => {
      release.resolve();
      await closeProvider();
    });
    if (operation === "disconnect") connect(1);
    const pending =
      operation === "disconnect"
        ? app.inject({
            method: "DELETE",
            url: "/api/youtube",
            headers,
            payload: { removeFeeds: true },
          })
        : (await authorize()).complete();
    await started.promise;

    // The other server finishes a fresh authorization while the first reply is in transit.
    connect(1, "replacement");
    const channel = `UC${"s".repeat(22)}`;
    const feed = database.feeds.createFeed(1, {
      feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`,
      title: "New channel",
    });
    database.connection
      .prepare("INSERT INTO youtube_feeds (user_id,channel_id,feed_id) VALUES (1,?,?)")
      .run(channel, feed.id);
    const status = service.status(1);
    release.resolve();
    const result = await pending;
    expect(service.status(1)).toEqual(status);
    expect(database.feeds.listFeeds(1)).toEqual([feed]);
    if (operation === "disconnect") expect(result.statusCode).toBe(409);
    else expect(result.headers.location).toBe("/settings/feeds?youtube=failed");
  },
);

it("syncs each account once when another server finishes the second account first", async ({
  expect,
}) => {
  const file = temporaryPath("library.db");
  const first = openTestDatabase(file);
  const second = openTestDatabase(file);
  const auth = createTestAuth(first, { maxAccounts: 2 });
  await auth.register("reader", "reader-password");
  await auth.register("partner", "partner-password");
  const key = randomBytes(32);
  const { service, connect } = createTestYouTube(first, "http://localhost", key);
  const partner = createTestYouTube(second, "http://localhost", key).service;
  connect(1);
  connect(2);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let checks = 0;
  const closeProvider = await startYouTubeProvider(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/token") {
      response.end(JSON.stringify({ access_token: "access" }));
      return;
    }
    if (++checks === 1) {
      started.resolve();
      await release.promise;
    }
    response.end(JSON.stringify({ items: [] }));
  });
  afterTest(async () => {
    release.resolve();
    await Promise.all([service.stop(), partner.stop()]);
    await closeProvider();
  });
  service.start();
  await started.promise;
  partner.start();
  await partner.stop();
  release.resolve();
  await expect
    .poll(() => [service.status(1).lastSyncAt, service.status(2).lastSyncAt])
    .not.toContain(null);
  await service.stop();
  expect(checks).toBe(2);
});
