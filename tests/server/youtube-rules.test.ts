import { readFileSync } from "node:fs";
import Sqlite from "better-sqlite3";
import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { RuleRepository } from "../../src/server/features/rules/repository.js";
import { createTestApp } from "../helpers/app.js";
import { afterTest } from "../helpers/resources.js";
import { registerReader } from "../helpers/session.js";
import { startRevocationProvider } from "../helpers/youtube.js";

it.each(["disconnect", "backup"])(
  "keeps a Shorts filter repurposed for a personal feed during %s",
  async (action) => {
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
    afterTest(await startRevocationProvider());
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
