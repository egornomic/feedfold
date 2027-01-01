import { request } from "playwright-core";
import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { afterTest } from "../helpers/resources.js";
import { registerReader } from "../helpers/session.js";
import { startRevocationProvider } from "../helpers/youtube.js";

it("keeps a reader's connected channels and filters if account deletion cannot commit", async () => {
  const database = new AppDatabase(":memory:");
  const { app, youtube, close } = await createTestApp(database, new AuthService(database.auth), {
    youtubeOrigin: "http://localhost",
  });
  afterTest(async () => {
    await close();
    database.close();
  });
  const headers = { cookie: await registerReader(app) };
  if (!youtube) throw new Error("Missing YouTube service");
  youtube.connect(1);
  youtube.service.createShortsRule(1);
  const channel = `UC${"s".repeat(22)}`;
  const feed = database.feeds.createFeed(1, {
    feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`,
    title: "Science reports",
  });
  database.connection
    .prepare("INSERT INTO youtube_feeds (user_id, channel_id, feed_id) VALUES (1, ?, ?)")
    .run(channel, feed.id);
  let revocations = 0;
  afterTest(
    await startRevocationProvider(() => {
      revocations++;
    }),
  );
  const remove = () => app.inject({ method: "DELETE", url: "/api/auth/account", headers });
  const session = () => app.inject({ url: "/api/auth/session", headers });

  // Exercise an actual SQLite constraint failure at the last step of deletion.
  database.connection.exec(`
    CREATE TABLE retained_accounts (user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT);
    INSERT INTO retained_accounts VALUES (1);
  `);
  const refused = await remove();
  expect(refused.statusCode).toBeGreaterThanOrEqual(400);
  expect((await session()).statusCode).toBe(200);
  expect({
    titles: database.feeds.listFeeds(1).map((subscription) => subscription.title),
    filters: database.rules.listRules(1).length,
    youtube: youtube.service.status(1),
    revocations,
  }).toMatchObject({
    titles: ["Science reports"],
    filters: 1,
    youtube: { connected: true, feedCount: 1 },
    revocations: 0,
  });

  database.connection.exec("DELETE FROM retained_accounts");
  expect((await remove()).statusCode).toBe(204);
  expect((await session()).statusCode).toBe(401);
  expect(youtube.service.status(1).connected).toBe(false);
  expect(database.feeds.listFeeds(1)).toEqual([]);
  expect(database.rules.listRules(1)).toEqual([]);
  await expect.poll(() => revocations).toBe(1);
  expect(database.connection.pragma("foreign_key_check")).toEqual([]);
});

it("keeps a new login when the previous account's YouTube revocation finishes", async () => {
  const database = new AppDatabase(":memory:");
  const auth = new AuthService(database.auth, 20, { maxAccounts: 2, registrationMode: "open" });
  const { app, youtube, close } = await createTestApp(database, auth, {
    youtubeOrigin: "http://localhost",
  });
  const baseURL = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await request.newContext({ baseURL });
  const revoking = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const closeProvider = await startRevocationProvider(() => {
    revoking.resolve();
    return finish.promise;
  });
  afterTest(async () => {
    finish.resolve();
    await browser.dispose();
    await close();
    await closeProvider();
    database.close();
  });
  if (!youtube) throw new Error("Missing YouTube service");
  const password = "reader-password";
  const first = await browser.post("/api/auth/register", { data: { username: "first", password } });
  expect(first.status()).toBe(201);
  youtube.connect(1);
  const next = { username: "second", password };
  await auth.register(next.username, password);

  // The tabs share a cookie. A slow reply must not sign the new reader out.
  const deletion = browser.delete("/api/auth/account");
  await revoking.promise;
  expect((await browser.post("/api/auth/login", { data: next })).status()).toBe(200);
  finish.resolve();
  expect((await deletion).status()).toBe(204);
  const session = await browser.get("/api/auth/session");
  expect(await session.json()).toMatchObject({ user: { username: "second" } });
});
