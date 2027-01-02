import Sqlite from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrateDatabase } from "../../src/server/migrations.js";
import type { Feed } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { afterTest, temporaryPath } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";

describe("library setup", () => {
  it("uses the chosen defaults after a full disk interrupts the first setup", () => {
    const file = temporaryPath();
    const setup = new Sqlite(file);
    try {
      setup.pragma("max_page_count = 64");
      expect(() => migrateDatabase(setup)).toThrow(
        expect.objectContaining({ code: "SQLITE_FULL" }),
      );
    } finally {
      setup.close();
    }

    const library = openTestDatabase(file, 10);
    expect(library.settings.getSettings(1)).toMatchObject({
      ordering: "balanced",
      pollIntervalMinutes: 10,
    });
  });

  it("uses the library interval for each new account and keeps each reader's changes", async () => {
    const database = openTestDatabase(":memory:", 10);
    const auth = createTestAuth(database, { maxAccounts: 2 });
    const { app, close } = await createTestApp(database, auth);
    afterTest(close);

    const subscribe = async (cookie: string, publication: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/feeds",
        headers: { cookie },
        payload: {
          sourceKind: "published",
          feedUrl: `https://example.test/${publication}.xml`,
          paused: true,
        },
      });
      expect(response.statusCode).toBe(200);
      return response.json<Feed>().pollIntervalMinutes;
    };

    const reader = await registerReader(app);
    expect(await subscribe(reader, "news")).toBe(10);
    const save = await app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie: reader },
      payload: { pollIntervalMinutes: 180 },
    });
    expect(save.statusCode).toBe(200);

    const other = await registerReader(app, "other-reader");
    expect(await subscribe(other, "weather")).toBe(10);
    expect(await subscribe(reader, "sports")).toBe(180);
  });
});
