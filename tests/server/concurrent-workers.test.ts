import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import Sqlite from "better-sqlite3";
import { parseOpml } from "feedsmith";
import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import type { FeedPreview } from "../../src/shared/feed-preview.js";
import type { BootstrapData, Feed } from "../../src/shared/types.js";
import { liveOpenAiProvider } from "../helpers/ai-provider.js";
import { createTestApp } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { afterTest } from "../helpers/resources.js";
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
  afterTest(async () => {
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

async function library(options?: Parameters<typeof createTestApp>[2]) {
  const dir = await mkdtemp(join(tmpdir(), "feedfold-library-"));
  const file = join(dir, "feedfold.db");
  const database = new AppDatabase(file);
  const { app, close } = await createTestApp(database, new AuthService(database.auth), options);
  afterTest(async () => {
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

it("reports a busy library and accepts the edit once the other writer finishes", async () => {
  const { file, database, app, cookie } = await library();
  database.connection.pragma("busy_timeout = 25");
  const language = () => database.settings.getSettings(1).translationLanguage;
  const before = language();
  const save = () =>
    app.inject({
      method: "PATCH",
      url: "/api/settings",
      headers: { cookie },
      payload: { translationLanguage: "Norwegian" },
    });
  const writer = new Sqlite(file);
  try {
    writer.exec("BEGIN IMMEDIATE");
    const delayed = await save();
    expect(delayed.statusCode).toBe(503);
    expect(delayed.json().error).toMatch(/busy.*try again/i);
    expect(language()).toBe(before);
  } finally {
    writer.close();
  }
  expect((await save()).statusCode).toBe(200);
  expect(language()).toBe("Norwegian");
});

async function editLibrary(file: string, sql: string, ...values: (string | number)[]) {
  const writer = new Worker(new URL("../helpers/commit-edit.ts", import.meta.url), {
    execArgv: [],
    workerData: { file, sql, values },
  });
  const finished = once(writer, "exit");
  afterTest(async () => {
    await finished;
  });
  await once(writer, "message");
  return { finished };
}

it.each(["summary", "translation"] as const)(
  "discards the %s if another device is committing a prompt change",
  async (action) => {
    const { providers, requests } = await liveOpenAiProvider();
    const { file, database, app, cookie } = await library({ aiProviders: providers });
    await addJournal(database, "https://journal.test");
    const article = database.articles.listArticlePage(1, { state: "all" }).articles[0];
    if (!article) throw new Error("Missing journal entry");
    const model = await app.inject({
      method: "PATCH",
      url: "/api/ai/features/article_summary",
      headers: { cookie },
      payload: { provider: "openai" },
    });
    expect(model.statusCode).toBe(200);
    const generate = () =>
      app.inject({
        method: "POST",
        url: `/api/articles/${article.id}/${action}`,
        headers: { cookie },
        payload: {
          credential: { provider: "openai", apiKey: crypto.randomUUID() },
          ...(action === "summary"
            ? { promptId: null, regenerate: false }
            : { sourceKind: "feed" }),
        },
      });
    const { finished } = await editLibrary(
      file,
      "UPDATE settings SET summary_prompt = ?, translation_prompt = ? WHERE user_id = 1",
      "Give a title.",
      "Use short sentences.",
    );
    const answer = await generate();
    await finished;
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ code: "PROMPT_CHANGED" });
    expect(database.articles.getArticle(1, article.id)?.aiSummary).toBeNull();
    expect(database.ai.getArticleAiTranslation(1, article.id, "English", "feed")).toBeNull();
    expect((await generate()).statusCode).toBe(200);
    expect(requests).toHaveLength(2);
  },
);

it("keeps both changes when one device saves an article as another marks it read", async () => {
  const { database, file } = await library();
  await addJournal(database, "https://journal.test");
  const story = database.articles.listArticlePage(1, { state: "unread" }).articles[0];
  if (!story) throw new Error("Missing journal entry");
  const { finished } = await editLibrary(
    file,
    "UPDATE library_articles SET is_read = 1, read_at = ? WHERE user_id = 1 AND article_id = ?",
    new Date().toISOString(),
    story.id,
  );
  expect(() => database.articles.updateArticleState(1, story.id, { isSaved: true })).not.toThrow();
  await finished;
  expect(database.articles.getArticle(1, story.id)).toMatchObject({ isRead: true, isSaved: true });
});

async function runWriter(url: URL, workerData: object) {
  const writer = new Worker(url, {
    execArgv: [],
    workerData,
  });
  afterTest(async () => {
    const stopped = once(writer, "exit");
    writer.postMessage("stop");
    await stopped;
  });
  await once(writer, "message");
}

async function journalFolders() {
  const { file, database, app, cookie } = await library();
  const folders = ["Current", "Archive"].map(
    (name) => database.folders.createFolder(1, { name }).id,
  );
  const feed = await addJournal(database, "https://journal.test", folders[0]);
  function startMoves() {
    return runWriter(new URL("../helpers/move-feed.ts", import.meta.url), {
      file,
      folders,
      feedId: feed.id,
    });
  }
  return { app, cookie, folders, database, feed, startMoves };
}

it("keeps the sidebar counts and feed location consistent while another server moves a feed", async () => {
  const { app, cookie, folders, startMoves } = await journalFolders();
  await startMoves();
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
  const { database, startMoves } = await journalFolders();
  for (let month = 1; month <= 48; month++) {
    database.folders.createFolder(1, { name: `Month ${month}` });
  }
  await startMoves();
  for (let i = 0; i < 600; i++) {
    const folders = parseOpml(database.opml.export(1)).body?.outlines;
    const current = folders?.find((folder) => folder.text === "Current");
    expect(current?.outlines?.map((feed) => feed.xmlUrl)).toEqual(["https://journal.test/feed"]);
  }
});

it("shows counts for the current feed folder while the other server moves it", async () => {
  const { app, cookie, feed, folders, database, startMoves } = await journalFolders();
  const [winter] = folders;
  if (!winter) throw new Error("Missing winter folder");
  database.rules.createRule(1, {
    name: "Winter only",
    folderId: winter,
    action: "keep",
    conditionOperator: "and",
    conditions: [{ field: "title", pattern: "winter" }],
  });
  await startMoves();
  const counts = new Set<number>();
  for (let i = 0; i < 300; i++) {
    const response = await app.inject({ url: `/api/feeds/${feed.id}`, headers: { cookie } });
    const { folderId, unreadCount } = response.json<Feed>();
    expect(unreadCount).toBe(folderId === winter ? 0 : 3);
    counts.add(unreadCount);
  }
  expect(counts).toEqual(new Set([0, 3]));
});

it("previews the channel name and latest report from the same refresh", async () => {
  const { file, database, app, cookie } = await library();
  const feedUrl = "https://www.youtube.com/feeds/videos.xml?channel_id=UCsXVk37bltHxD1rDPwtNM8Q";
  await database.feeds.previewSubscription(1, feedUrl, async () => ({
    httpStatus: 200,
    etag: null,
    title: "Morning",
    siteUrl: null,
    articles: ["Morning", "Evening"].map((name) => ({
      title: `${name} news`,
      externalId: name,
      url: `https://reports.test/${name}`,
      author: null,
      summary: "",
      imageUrl: null,
      publishedAt: null,
      feedContentHtml: null,
    })),
  }));
  const feed = database.feeds.createFeed(1, { feedUrl });
  await runWriter(new URL("../helpers/publish-report.ts", import.meta.url), {
    file,
    feedId: feed.id,
  });
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const response = await app.inject({
      method: "POST",
      url: "/api/feeds/discover",
      headers: { cookie },
      payload: { url: feedUrl },
    });
    expect(response.statusCode).toBe(200);
    const { preview } = response.json<{ preview: FeedPreview }>();
    expect(preview.articles[0]?.title).toEqual(`${preview.title} news`);
    seen.add(preview.title);
  }
  expect(seen).toEqual(new Set(["Morning", "Evening"]));
});
