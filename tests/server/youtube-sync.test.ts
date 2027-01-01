import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { afterTest } from "../helpers/resources.js";
import { createTestYouTube, startYouTubeProvider } from "../helpers/youtube.js";

it.each(["authorization", "sync", "sync failure", "disconnect"] as const)(
  "preserves a replacement connection after a late YouTube %s",
  async (operation) => {
    const database = new AppDatabase(":memory:");
    const { service, connect } = createTestYouTube(database, "http://localhost");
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
            scope: "https://www.googleapis.com/auth/youtube.readonly",
          }),
        );
      } else if (path === "/youtube/v3/channels") {
        if (operation === "authorization") {
          started.resolve();
          await release.promise;
        }
        response.end(
          JSON.stringify({
            items: [{ id: `UC${"r".repeat(22)}`, snippet: { title: "Reader channel" } }],
          }),
        );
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
      await service.stop();
      await closeProvider();
      database.close();
    });
    if (operation === "disconnect") connect(1);
    const pending =
      operation === "disconnect"
        ? service.disconnect(1, true)
        : service.connect(1, "code", "verifier", false);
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
    const [result] = await Promise.allSettled([pending]);
    expect(service.status(1)).toEqual(status);
    expect(database.feeds.listFeeds(1)).toEqual([feed]);
    expect(result).toMatchObject({ status: "rejected", reason: { status: 409 } });
  },
);

it("syncs each account once when another server finishes the second account first", async () => {
  const directory = await mkdtemp(join(tmpdir(), "feedfold-youtube-"));
  const file = join(directory, "library.db");
  const first = new AppDatabase(file);
  const second = new AppDatabase(file);
  const auth = new AuthService(first.auth, 20, { maxAccounts: 2 });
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
    first.close();
    second.close();
    await rm(directory, { recursive: true, force: true });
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
