import { once } from "node:events";
import { Worker } from "node:worker_threads";
import Sqlite from "better-sqlite3";
import { parseOpml } from "feedsmith";
import { expect, it, vi } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import type { FeedPreview } from "../../src/shared/feed-preview.js";
import type { ArticlePage, BootstrapData, Feed } from "../../src/shared/types.js";
import { liveOpenAiProvider } from "../helpers/ai-provider.js";
import { createTestApp, openPublisherReader } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { addJournal, createReaderFeed, journalEdition } from "../helpers/reader-backlog.js";
import { afterTest, temporaryPath } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";
import { createTestYouTube } from "../helpers/youtube.js";
import { startYouTubeProvider } from "../helpers/youtube-provider.js";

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
  const file = temporaryPath();
  const first = await openPublisherReader(file);
  const second = await openPublisherReader(file);
  const { database } = first;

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

it.each(["startup", "download"])(
  "finishes a queued article despite a long write during %s",
  async (phase) => {
    const file = temporaryPath();
    const { database, extractionQueue } = await openPublisherReader(file);
    database.connection.pragma("busy_timeout = 25");
    let downloads = 0;
    const origin = await serve(async (_request, response) => {
      downloads++;
      if (phase === "download") await changeLanguage(file);
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<article><p>${"Reporting from the field. ".repeat(50)}</p></article>`);
    });
    await addJournal(database, origin);
    const [article] = database.articles.listArticlePage(1, { state: "all" }).articles;
    if (!article) throw new Error("Missing journal entry");
    database.extractions.requestExtraction(1, article.id);
    if (phase === "startup") await changeLanguage(file);
    expect(() => extractionQueue.start()).not.toThrow();
    await expect
      .poll(() => database.articles.getArticle(1, article.id))
      .toMatchObject({
        extractionStatus: "complete",
        contentHtml: expect.stringContaining("Reporting from the field"),
      });
    await extractionQueue.waitForIdle();
    expect(downloads).toBe(1);
    expect(database.settings.getSettings(1).translationLanguage).toBe("Swedish");
  },
);

it("resumes scheduled feed checks after a busy startup", async () => {
  const { file, database, services } = await library({ fetchSource: fetch });
  database.connection.pragma("busy_timeout = 25");
  const origin = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(journalEdition());
  });
  const feed = database.feeds.createFeed(1, { feedUrl: origin });
  await changeLanguage(file);
  expect(() => services.refreshService.start()).not.toThrow();
  await expect.poll(() => database.feeds.getFeed(1, feed.id)?.totalCount).toBe(1);
});

it.each(["startup", "download"])(
  "finishes the daily YouTube sync once despite a library write during %s",
  async (phase) => {
    const file = temporaryPath();
    const database = openTestDatabase(file);
    database.connection.pragma("busy_timeout = 25");
    const { service, connect } = createTestYouTube(database, "http://localhost");
    await createTestAuth(database).register("reader", "reader-password");
    connect(1);
    let downloads = 0;
    const channelId = "UCsXVk37bltHxD1rDPwtNM8Q";
    const close = await startYouTubeProvider(async (request, response) => {
      if (request.url === "/token") {
        response.end(JSON.stringify({ access_token: "access" }));
        return;
      }
      downloads++;
      if (phase === "download") await changeLanguage(file);
      response.end(
        JSON.stringify({
          items: [{ snippet: { title: "Science", resourceId: { channelId } } }],
        }),
      );
    });
    afterTest(close);
    afterTest(() => service.stop());
    if (phase === "startup") await changeLanguage(file);
    service.start();
    await expect.poll(() => service.status(1).feedCount).toBe(1);
    expect(database.feeds.listFeeds(1)).toMatchObject([{ title: "Science" }]);
    expect(database.settings.getSettings(1).translationLanguage).toBe("Swedish");
    expect(downloads).toBe(1);
  },
);

it("keeps a completed feed download across a long library write", async () => {
  const file = temporaryPath();
  const { database, refreshService } = await openPublisherReader(file);
  database.connection.pragma("busy_timeout = 25");
  let downloads = 0;
  const origin = await serve(async (_request, response) => {
    downloads++;
    await changeLanguage(file);
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(journalEdition());
  });
  const feed = await addJournal(database, origin);
  refreshService.request([feed.id]);
  await refreshService.waitForIdle();
  const stories = database.articles.listArticlePage(1, { state: "all" }).articles;
  expect(stories.map((story) => story.title)).toContain("Overnight progress");
  expect(database.feeds.getFeed(1, feed.id)?.refreshing).toBe(false);
  expect(downloads).toBe(1);
  expect(database.settings.getSettings(1).translationLanguage).toBe("Swedish");
});

it("keeps a publisher's pause when another process writes during the response", async () => {
  const file = temporaryPath();
  const { database, refreshService } = await openPublisherReader(file);
  database.connection.pragma("busy_timeout = 25");
  const requests: string[] = [];
  const origin = await serve(async (request, response) => {
    requests.push(request.url ?? "");
    await changeLanguage(file);
    response.writeHead(429, { "Retry-After": "300" });
    response.end();
  });
  const first = database.feeds.createFeed(1, { feedUrl: `${origin}/first` });
  const next = database.feeds.createFeed(1, { feedUrl: `${origin}/next` });
  refreshService.request([first.id]);
  await refreshService.waitForIdle();
  expect(database.feeds.getFeed(1, first.id)?.lastHttpStatus).toBe(429);
  refreshService.request([next.id]);
  await refreshService.waitForIdle();
  expect(requests).toEqual(["/first"]);
  expect(database.feeds.getFeed(1, next.id)?.refreshing).toBe(false);
});

it("closes a reader while a second process is committing a change", async () => {
  const file = temporaryPath();
  const database = new AppDatabase(file);
  database.connection.pragma("busy_timeout = 25");
  const { finished } = await changeLanguage(file);
  try {
    expect(() => database.close()).not.toThrow();
    expect(database.connection.open).toBe(false);
  } finally {
    await finished;
    if (database.connection.open) database.close();
  }
  expect(openTestDatabase(file).settings.getSettings(1).translationLanguage).toBe("Swedish");
});

async function library(options?: Parameters<typeof createTestApp>[2]) {
  const file = temporaryPath();
  const database = openTestDatabase(file);
  const auth = createTestAuth(database, { maxAccounts: 2 });
  const { app, services, close } = await createTestApp(database, auth, options);
  afterTest(close);
  return { file, database, app, services, cookie: await registerReader(app) };
}

async function newsLibrary() {
  const reader = await library();
  const { database, app, cookie } = reader;
  database.settings.updateSettings(1, { ordering: "balanced", groupRelatedArticles: true });
  // Prepare the same stored library on both sides of the reader upgrade.
  function addEdition(name: string, hour: number, titles: string[]) {
    const feed = createReaderFeed(database, name, `https://${name}.test/news.xml`);
    database.connection
      .prepare(`
        INSERT INTO articles (source_id, external_id, title, published_at, discovered_at)
        SELECT source_id, CAST(key AS TEXT), value,
          strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-' || key || ' seconds'), '2026-10-01'
        FROM feeds, json_each(?) WHERE feeds.id = ?
      `)
      .run(new Date(Date.UTC(2026, 9, 1, hour)).toISOString(), JSON.stringify(titles), feed.id);
  }
  addEdition("news", 12, [
    "Tesla and SpaceX end merger talks",
    "Tesla, SpaceX call off merger talks",
    "Local elections",
  ]);
  addEdition(
    "archive",
    9,
    Array.from({ length: 10_000 }, (_, i) => `City report ${i}`),
  );
  database.connection.exec(`
    INSERT INTO library_articles (user_id, article_id) SELECT 1, id FROM articles;
    INSERT INTO feed_articles (user_id, feed_id, article_id, delivered_at)
      SELECT 1, feeds.id, articles.id, '2026-10-01' FROM feeds JOIN articles USING (source_id);
  `);
  const get = async (query = "state=unread&groupBy=feed&limit=1") => {
    const response = await app.inject({ url: `/api/articles?${query}`, headers: { cookie } });
    expect(response.statusCode).toBe(200);
    return response.json<ArticlePage>();
  };
  return { ...reader, get };
}

it("serves another reader while preparing a large grouped library", async () => {
  const { get, app } = await newsLibrary();
  const cookie = await registerReader(app, "neighbor");
  const grouped = get();
  // Give the large request a head start. Compare response order without a wall-clock limit.
  await new Promise<void>((resolve) => setImmediate(resolve));
  const session = app.inject({ url: "/api/auth/session", headers: { cookie } });
  const first = await Promise.race([grouped.then(() => "grouped"), session.then(() => "session")]);
  expect((await session).json().user.username).toBe("neighbor");
  expect((await grouped).articles).toHaveLength(1);
  expect(first).toBe("session");
});

it("keeps grouped pages in order while a second server changes what the reader can see", async () => {
  const { get, file } = await newsLibrary();
  const first = await get();
  const [lead] = first.articles;
  if (!lead || !first.nextCursor) throw new Error("Missing first story");
  expect(first.continuesStory).toBe(true);
  const rest = await get(`cursor=${first.nextCursor}&through=story`);
  expect(rest.articles).toMatchObject([
    { title: "Tesla, SpaceX call off merger talks", storyId: lead.id },
  ]);
  if (!rest.nextCursor) throw new Error("Missing second story");
  const other = openTestDatabase(file);
  other.rules.createRule(1, {
    name: "Skip elections",
    action: "hide",
    conditions: [{ field: "title", pattern: "elections" }],
    conditionOperator: "and",
    enabled: true,
  });
  other.settings.updateSettings(1, { sortDirection: "oldest" });
  expect((await get(`cursor=${rest.nextCursor}`)).articles).toMatchObject([
    { title: "City report 0" },
  ]);
  expect((await get()).articles).toMatchObject([{ title: "City report 9999" }]);
});

it("regroups corrected headlines on refresh and keeps the story in the open list", async () => {
  const { get, database } = await newsLibrary();
  const first = await get();
  const [lead] = first.articles;
  if (!lead || !first.nextCursor) throw new Error("Missing first story");
  const correct = database.connection.prepare("UPDATE articles SET title = ? WHERE title = ?");
  correct.run("A new airport opens", "Tesla, SpaceX call off merger talks");
  const original = await get(`cursor=${first.nextCursor}&through=story`);
  expect(original.articles).toMatchObject([{ title: "A new airport opens", storyId: lead.id }]);
  const refresh = await get("state=unread&groupBy=feed&limit=3");
  expect(refresh.articles.map(({ title }) => title)).toEqual([
    lead.title,
    "A new airport opens",
    "City report 0",
  ]);
  expect(refresh.articles[0]?.storyId).toBeUndefined();
  correct.run("Tesla, SpaceX call off merger talks", "A new airport opens");
  expect((await get()).continuesStory).toBe(true);
});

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

it("shares the sign-in limit across servers while a feed refresh holds the writer", async () => {
  const file = temporaryPath();
  const options = { rateLimits: { requestsPerIp: { attempts: 3, windowMs: 60_000 } } };
  async function server() {
    const database = openTestDatabase(file);
    database.connection.pragma("busy_timeout = 25");
    const { app, close } = await createTestApp(database, createTestAuth(database, options));
    afterTest(close);
    return app;
  }
  const first = await server();
  const cookie = await registerReader(first);
  const second = await server();
  const writer = new Sqlite(file);
  const url = "/api/auth/session";
  try {
    writer.exec("BEGIN IMMEDIATE");
    const session = await second.inject({ url, headers: { cookie } });
    expect(session.statusCode).toBe(200);
    expect(session.json().user.username).toBe("reader");
    expect((await first.inject({ url })).statusCode).toBe(401);
    const limited = await second.inject({ url, headers: { cookie } });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  } finally {
    writer.close();
  }
  const restarted = await server();
  expect((await restarted.inject({ url: "/api/auth/config" })).statusCode).toBe(429);
});

function previousVisit(sqlite: Sqlite.Database, accountVisit?: string) {
  const earlier = new Date(Date.now() - 6 * 60_000).toISOString();
  sqlite.prepare("UPDATE sessions SET last_seen_at = ?").run(earlier);
  sqlite.prepare("UPDATE users SET last_active_at = ?").run(accountVisit ?? earlier);
  return earlier;
}

async function returningReader(accountVisit?: string) {
  const reader = await library();
  const sqlite = reader.database.connection;
  sqlite.pragma("busy_timeout = 25");
  const earlier = previousVisit(sqlite, accountVisit);
  const writer = new Sqlite(reader.file);
  afterTest(() => {
    writer.close();
  });
  writer.exec("BEGIN IMMEDIATE");
  const get = (url: string) => reader.app.inject({ url, headers: { cookie: reader.cookie } });
  return { writer, sqlite, earlier, get };
}

it("opens the reader immediately and records the visit when the writer finishes", async () => {
  const { writer, sqlite, get } = await returningReader();
  const start = new Date().toISOString();
  for (const url of ["/api/articles", "/api/auth/session"]) {
    expect((await get(url)).statusCode).toBe(200);
  }
  const end = new Date().toISOString();
  writer.exec("COMMIT");
  const activity = sqlite.prepare(
    `SELECT last_seen_at, last_active_at FROM sessions JOIN users ON user_id = users.id
     WHERE last_seen_at BETWEEN ? AND ? AND last_active_at BETWEEN ? AND ?`,
  );
  await expect.poll(() => activity.get(start, end, start, end)).toBeDefined();
});

it("keeps the session and account on separate five-minute intervals during a refresh", async () => {
  const otherDevice = Date.now();
  const { writer, sqlite, get } = await returningReader(new Date(otherDevice).toISOString());
  const interval = 5 * 60_000;
  const first = otherDevice + interval - 100;
  const second = first + 200;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    // The session is due first. The other device kept the account active longer.
    for (const time of [first, second, first + interval]) {
      vi.setSystemTime(time);
      expect((await get("/api/auth/session")).statusCode).toBe(200);
    }
    writer.exec("COMMIT");
  } finally {
    vi.useRealTimers();
  }
  const activity = sqlite.prepare(
    "SELECT last_seen_at, last_active_at FROM sessions JOIN users ON user_id = users.id",
  );
  await expect
    .poll(() => activity.get())
    .toEqual({
      last_seen_at: new Date(first + interval).toISOString(),
      last_active_at: new Date(second).toISOString(),
    });
});

it("keeps a visit just before the idle deadline when another server takes over", async () => {
  const { database, file, app, cookie } = await library();
  const other = new AppDatabase(file);
  other.connection.pragma("busy_timeout = 25");
  const first = await createTestApp(other, createTestAuth(other));
  const writer = new Sqlite(file);
  const visit = { url: "/api/auth/session", headers: { cookie } };
  const idleDeadline = Date.now();
  const expires = idleDeadline + 200;
  database.connection
    .prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ?")
    .run(new Date(idleDeadline - 7 * 86_400_000).toISOString(), new Date(expires).toISOString());
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    writer.exec("BEGIN IMMEDIATE");
    vi.setSystemTime(idleDeadline - 100);
    try {
      expect((await first.app.inject(visit)).statusCode).toBe(200);
    } finally {
      await first.close();
    }
    other.close();
    vi.setSystemTime(idleDeadline + 100);
    expect((await app.inject(visit)).statusCode).toBe(200);
    vi.setSystemTime(expires);
    expect((await app.inject(visit)).statusCode).toBe(401);
  } finally {
    writer.close();
    vi.useRealTimers();
    if (other.connection.open) other.close();
  }
  const lastVisit = database.connection.prepare("SELECT last_seen_at FROM sessions").pluck();
  await expect.poll(() => lastVisit.get()).toBe(new Date(idleDeadline - 100).toISOString());
});

it("records the last visit when a reader quits during a library write", async () => {
  const file = temporaryPath();
  const database = new AppDatabase(file);
  const { app, close } = await createTestApp(database, createTestAuth(database));
  const cookie = await registerReader(app);
  const earlier = previousVisit(database.connection);
  const { finished } = await changeLanguage(file);
  try {
    const visit = await app.inject({ url: "/api/auth/session", headers: { cookie } });
    expect(visit.statusCode).toBe(200);
  } finally {
    await close();
    database.close();
  }
  await finished;
  const reopened = openTestDatabase(file);
  const visit = reopened.connection.prepare(
    `SELECT 1 FROM sessions JOIN users ON user_id = users.id
     WHERE last_seen_at > ? AND last_active_at > ?`,
  );
  expect(visit.get(earlier, earlier)).toBeDefined();
});

it("keeps the account active after another server signs out a returning reader", async () => {
  const { writer, sqlite, earlier, get } = await returningReader();
  const session = () => get("/api/auth/session");
  writer.exec("DELETE FROM sessions");
  expect((await session()).statusCode).toBe(200);
  writer.exec("COMMIT");
  expect((await session()).statusCode).toBe(401);
  const active = sqlite.prepare("SELECT last_active_at FROM users").pluck();
  await expect.poll(() => active.get()).not.toBe(earlier);
  expect((await session()).statusCode).toBe(401);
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

function changeLanguage(file: string) {
  return editLibrary(
    file,
    "UPDATE settings SET translation_language = ? WHERE user_id = 1",
    "Swedish",
  );
}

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
    // Start the competing edit only after the provider has received the old prompt.
    const { providers, requests } = await liveOpenAiProvider(async () => {
      if (requests.length === 1) {
        await editLibrary(
          file,
          "UPDATE settings SET summary_prompt = ?, translation_prompt = ? WHERE user_id = 1",
          "Give a title.",
          "Use short sentences.",
        );
      }
    });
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
    const answer = await generate();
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
