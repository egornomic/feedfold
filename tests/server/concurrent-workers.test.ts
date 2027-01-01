import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { parseOpml } from "feedsmith";
import { expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import type { BootstrapData } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { registerReader } from "../helpers/session.js";

async function subscribe(database: AppDatabase, origin: string, folderId: number | null = null) {
  const feedUrl = `${origin}/feed`;
  await database.feeds.previewSubscription(1, feedUrl, async () => ({
    title: "News",
    siteUrl: origin,
    articles: ["spring", "summer", "autumn"].map((name) => ({
      externalId: name,
      title: name,
      url: `${origin}/${name}`,
      author: null,
      publishedAt: null,
      summary: "",
      imageUrl: null,
      feedContentHtml: null,
    })),
  }));
  return database.feeds.createFeed(1, { feedUrl, folderId });
}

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

  await subscribe(database, origin);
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

async function libraryWithMovingFeed() {
  const dir = await mkdtemp(join(tmpdir(), "feedfold-sidebar-"));
  const file = join(dir, "feedfold.db");
  const database = new AppDatabase(file);
  const { app, close } = await createTestApp(database, new AuthService(database.auth));
  const cookie = await registerReader(app);
  const folders = ["Current", "Archive"].map(
    (name) => database.folders.createFolder(1, { name }).id,
  );
  const feed = await subscribe(database, "https://journal.test", folders[0]);
  const writer = new Worker(new URL("../helpers/move-feed.ts", import.meta.url), {
    execArgv: [],
    workerData: { file, folders, feedId: feed.id },
  });
  onTestFinished(async () => {
    const stopped = once(writer, "exit");
    writer.postMessage("stop");
    await stopped;
    await close();
    database.close();
    await rm(dir, { recursive: true, force: true });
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
