import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import Sqlite from "better-sqlite3";
import { parseOpml } from "feedsmith";
import { expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import type { BootstrapData } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { registerReader } from "../helpers/session.js";

it("downloads each queued article once when two servers resume the same library with one slot", async () => {
  const requests: string[] = [];
  let active = 0;
  let peak = 0;
  const origin = await serve((request, response) => {
    requests.push(request.url ?? "");
    peak = Math.max(peak, ++active);
    setTimeout(() => {
      active--;
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<article><p>${"Reporting from the field. ".repeat(50)}</p></article>`);
    }, 30);
  });
  const dir = await mkdtemp(join(tmpdir(), "feedfold-extractions-"));
  const file = join(dir, "feedfold.db");
  const policy = serverPolicy({ articleExtractionsConcurrent: 1 });
  const open = () =>
    createApplicationServices({
      database: new AppDatabase(file, 30, policy),
      credentialCipher: null,
      feedFetcher: fetch,
    });
  const first = open();
  const second = open();
  const { database } = first;
  onTestFinished(async () => {
    for (const worker of [first, second]) {
      await worker.extractionQueue.stop();
      worker.database.close();
    }
    await rm(dir, { recursive: true, force: true });
  });

  await addJournal(database, origin);
  const stories = () => database.articles.listArticlePage(1, { state: "all" }).articles;
  for (const article of stories()) {
    database.extractions.requestExtraction(1, article.id);
  }
  first.extractionQueue.start();
  second.extractionQueue.start();
  await Promise.all([first.extractionQueue.waitForIdle(), second.extractionQueue.waitForIdle()]);
  expect(stories().map((article) => article.extractionError)).toEqual([null, null, null]);
  expect(requests.sort()).toEqual(["/autumn", "/spring", "/summer"]);
  expect(peak).toBe(1);
});

async function library() {
  const dir = await mkdtemp(join(tmpdir(), "feedfold-library-"));
  const file = join(dir, "feedfold.db");
  const database = new AppDatabase(file);
  const { app, close } = await createTestApp(database, new AuthService(database.auth));
  onTestFinished(async () => {
    await close();
    database.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { file, database, app, cookie: await registerReader(app) };
}

it("reads the last committed settings while another server is writing", async () => {
  const { file, database, app, cookie } = await library();
  database.connection.pragma("busy_timeout = 50");
  const settings = () => app.inject({ url: "/api/bootstrap", headers: { cookie } });
  const before = (await settings()).json<BootstrapData>().settings;
  const writer = new Sqlite(file);
  try {
    writer.exec("BEGIN IMMEDIATE");
    writer.prepare("UPDATE settings SET translation_language = ? WHERE user_id = 1").run("Swedish");
    const whileEditing = await settings();
    expect(whileEditing.statusCode).toBe(200);
    expect(whileEditing.json<BootstrapData>().settings).toEqual(before);
    writer.exec("COMMIT");
    expect((await settings()).json<BootstrapData>().settings.translationLanguage).toBe("Swedish");
  } finally {
    writer.close();
  }
});

it("keeps both changes when one device saves an article as another marks it read", async () => {
  const { database, file } = await library();
  await addJournal(database, "https://journal.test");
  const story = database.articles.listArticlePage(1, { state: "unread" }).articles[0];
  if (!story) throw new Error("Missing journal entry");
  const writer = new Worker(new URL("../helpers/read-article.ts", import.meta.url), {
    execArgv: [],
    workerData: { file, articleId: story.id },
  });
  const finished = once(writer, "exit");
  onTestFinished(async () => {
    await finished;
  });
  await once(writer, "message");
  expect(() => database.articles.updateArticleState(1, story.id, { isSaved: true })).not.toThrow();
  await finished;
  expect(database.articles.getArticle(1, story.id)).toMatchObject({ isRead: true, isSaved: true });
});

async function libraryWithMovingFeed() {
  const { file, database, app, cookie } = await library();
  const folders = ["Current", "Archive"].map(
    (name) => database.folders.createFolder(1, { name }).id,
  );
  const feed = await addJournal(database, "https://journal.test", folders[0]);
  const writer = new Worker(new URL("../helpers/move-feed.ts", import.meta.url), {
    execArgv: [],
    workerData: { file, folders, feedId: feed.id },
  });
  onTestFinished(async () => {
    const stopped = once(writer, "exit");
    writer.postMessage("stop");
    await stopped;
  });
  await once(writer, "message");
  return { app, cookie, folders, database };
}

it("keeps the sidebar counts and feed location consistent while another server moves a feed", async () => {
  const { app, cookie, folders } = await libraryWithMovingFeed();
  const seen = new Set<number>();
  for (let i = 0; i < 300; i++) {
    const response = await app.inject({ url: "/api/bootstrap", headers: { cookie } });
    const { feeds, folders: sidebar } = response.json<BootstrapData>();
    const current = sidebar.find((folder) => folder.id === feeds[0]?.folderId);
    expect(current?.unreadCount).toBe(3);
    if (current) seen.add(current.id);
  }
  expect(seen).toEqual(new Set(folders));
});

it("exports each subscription under its current folder during a library reorganization", async () => {
  const { database } = await libraryWithMovingFeed();
  for (let month = 1; month <= 48; month++) {
    database.folders.createFolder(1, { name: `Month ${month}` });
  }
  for (let i = 0; i < 600; i++) {
    const folders = parseOpml(database.opml.export(1)).body?.outlines;
    const current = folders?.find((folder) => folder.text === "Current");
    expect(current?.outlines?.map((feed) => feed.xmlUrl)).toEqual(["https://journal.test/feed"]);
  }
});
