import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { assert, expect, it } from "vitest";
import { createDemoData } from "../../src/demo/fixtures.js";
import type { AppSettings } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { afterTest, temporaryPath } from "../helpers/resources.js";
import { cookieFrom, createTestAuth } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";

function sampleLibrary() {
  const file = temporaryPath();
  execFileSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), resolve(".codex/scripts/seed-database.ts"), file],
    { cwd: dirname(file), stdio: "pipe" },
  );
  return openTestDatabase(file);
}

it("provides a second page of observations and a history for bulk reading", () => {
  const { feeds, articles } = sampleLibrary();
  const log = feeds.listFeeds(1).find((feed) => feed.title === "Observatory log");
  if (!log) throw new Error("Missing sample log");
  const scope = { feedId: log.id, state: "unread" } as const;

  const first = articles.listArticlePage(1, scope);
  assert(first.nextCursor, "The log must have a second page");
  const second = articles.listArticlePage(1, { cursor: first.nextCursor });
  expect(second.articles.length).toBeGreaterThan(0);
  expect(articles.previewMarkRead(1, { ...scope, olderThanDays: 14 }).count).toBeGreaterThan(0);
});

it("accepts edits to the sample prompt with its original identity", async () => {
  const database = sampleLibrary();
  const { app, close } = await createTestApp(database, createTestAuth(database));
  afterTest(close);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "demo", password: "demo" },
  });
  const prompt = createDemoData().settings.customPrompts[0];
  if (!prompt) throw new Error("Missing sample prompt");
  const response = await app.inject({
    method: "PATCH",
    url: "/api/settings",
    headers: { cookie: cookieFrom(login.headers["set-cookie"]) },
    payload: {
      customPromptChanges: [{ edit: prompt, name: "Press clipping", prompt: prompt.prompt }],
    },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json<AppSettings>().customPrompts).toContainEqual({
    ...prompt,
    name: "Press clipping",
  });
});
