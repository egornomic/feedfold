import { readFileSync } from "node:fs";
import Sqlite from "better-sqlite3";
import { expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { RuleRepository } from "../../src/server/features/rules/repository.js";
import { createTestApp } from "../helpers/app.js";
import { registerReader } from "../helpers/session.js";
import { startRevocationProvider } from "../helpers/youtube.js";

it.each(["disconnect", "backup"])(
  "keeps a Shorts filter repurposed for a personal feed during %s",
  async (action) => {
    const database = new AppDatabase(":memory:");
    const { app, youtube, close } = await createTestApp(database, new AuthService(database.auth), {
      youtubeOrigin: "http://localhost",
    });
    onTestFinished(async () => {
      await close();
      database.close();
    });
    const headers = { cookie: await registerReader(app) };
    if (!youtube) throw new Error("Missing YouTube service");
    youtube.connect(1);
    youtube.service.createShortsRule(1);
    const [original] = database.rules.listRules(1);
    if (!original) throw new Error("Missing Shorts filter");
    const journal = database.feeds.createFeed(1, {
      feedUrl: "https://journal.test/rss",
      paused: true,
    });
    const personal = {
      name: "Hide sponsored stories",
      folderId: null,
      feedId: journal.id,
      conditions: [{ field: "title", pattern: "sponsored" }],
    };
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/rules/${original.id}`,
      headers,
      payload: personal,
    });
    expect(edit.statusCode).toBe(200);
    expect(edit.json()).toMatchObject(personal);
    youtube.service.createShortsRule(1);
    expect(database.rules.listRules(1)).toHaveLength(2);
    if (action === "backup") {
      const snapshot = new Sqlite(database.connection.serialize());
      try {
        snapshot.exec(
          readFileSync(
            new URL("../../scripts/sanitize-youtube-backup.sql", import.meta.url),
            "utf8",
          ),
        );
        expect(new RuleRepository(snapshot).listRules(1)).toMatchObject([personal]);
      } finally {
        snapshot.close();
      }
      return;
    }
    onTestFinished(await startRevocationProvider());
    const disconnect = await app.inject({
      method: "DELETE",
      url: "/api/youtube",
      headers,
      payload: { removeFeeds: true },
    });
    const remaining = await app.inject({ url: "/api/rules", headers });
    expect(remaining.json()).toMatchObject({ rules: [personal] });
    expect(disconnect.statusCode).toBe(204);
  },
);

it("keeps a reader's connected channels and filters if account deletion cannot commit", async () => {
  const database = new AppDatabase(":memory:");
  const { app, youtube, close } = await createTestApp(database, new AuthService(database.auth), {
    youtubeOrigin: "http://localhost",
  });
  onTestFinished(async () => {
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
  onTestFinished(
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
  expect(revocations).toBe(1);
  expect(database.connection.pragma("foreign_key_check")).toEqual([]);
});
