import { afterEach, expect, it, vi } from "vitest";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";
import { openTestDatabase } from "../helpers/storage.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function openLibrary(origin: string) {
  vi.stubEnv("NITTER_BASE_URLS", origin);
  const database = openTestDatabase(":memory:");
  const { refresh, close } = await createTestApp(database, new AuthService(database.auth), {
    fetchSource: fetch,
  });
  afterTest(close);
  const feed = database.feeds.createFeed(1, { feedUrl: `${origin}/press/rss` });
  return { database, refresh, origin, feed };
}

it("keeps X downloads and exported feed addresses on each library's own server", async () => {
  async function library(name: string) {
    const origin = await serve((_request, response) => {
      response.setHeader("Content-Type", "application/rss+xml");
      response.end(`<rss version="2.0"><channel><title>Press</title><link>https://x.com/press</link>
        <item><link>https://x.com/press/status/2095678312773554533</link>
        <description>From ${name}</description></item></channel></rss>`);
    });
    return { name, ...(await openLibrary(origin)) };
  }

  const first = await library("Chicago");
  const second = await library("London");
  for (const { name, database, refresh, origin, feed } of [first, second]) {
    expect(database.opml.export(1)).toContain(`xmlUrl="${origin}/press/rss"`);
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(database.articles.listArticlePage(1, { state: "all" }).articles).toMatchObject([
      { summary: `From ${name}` },
    ]);
  }
});

it("checks a corrected X thread when opening a separate library on the same server", async () => {
  const opening = "2095678312773554532";
  const latest = "2095678312773554533";
  const post = (id: string, text: string) => `<div class="timeline-item"><div class="tweet-body">
    <div class="tweet-header"><span class="tweet-date"><a href="/press/status/${id}#m">Today</a></span></div>
    <div class="tweet-content">${text}</div></div></div>`;
  let headline = "Meeting on Sunday";
  let visits = 0;
  const origin = await serve((request, response) => {
    if (request.url?.endsWith("/rss")) {
      response.end(`<rss version="2.0"><channel><title>Press</title><link>https://x.com/press</link>
        <item><link>https://x.com/press/status/${latest}</link>
        <pubDate>Wed, 30 Dec 2026 10:00:00 GMT</pubDate>
        <description>Details in the opening post.</description></item></channel></rss>`);
      return;
    }
    visits++;
    response.end(`<div class="main-thread"><div class="before-tweet">${post(opening, headline)}</div>
      <div id="m">${post(latest, "Details in the opening post.")}</div></div>`);
  });
  async function read() {
    const { database, feed, refresh } = await openLibrary(origin);
    for (let i = 0; i < 2; i++) {
      refresh.request([feed.id]);
      await refresh.waitForIdle();
    }
    return database.articles
      .listArticlePage(1, { state: "all" })
      .articles.map((article) => article.summary);
  }

  expect(await read()).toContain("Meeting on Sunday");
  expect(visits).toBe(1);
  headline = "Meeting on Monday";
  expect(await read()).toContain("Meeting on Monday");
  expect(visits).toBe(2);
});
