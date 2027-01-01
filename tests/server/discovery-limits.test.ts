import { expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import type { FeedPreview } from "../../src/shared/feed-preview.js";
import type { Feed } from "../../src/shared/types.js";
import { serve } from "../helpers/publisher.js";
import { registerReader } from "../helpers/session.js";

async function startReader(outboundRequestsPerDay: number) {
  const database = new AppDatabase(
    ":memory:",
    20,
    serverPolicy({ outboundRequestsPerDay, outboundRequestsConcurrent: 1 }),
  );
  const services = createApplicationServices({
    database,
    credentialCipher: null,
    feedFetcher: fetch,
    webFeed: { allowPrivateNetworks: true, settleQuietMs: 50, settleTimeoutMs: 500 },
  });
  const app = await createApp({
    ...services,
    authService: new AuthService(database.auth, 20, { registrationMode: "open", maxAccounts: 2 }),
  });
  onTestFinished(async () => {
    await app.close();
    await services.refreshService.stop();
    await services.webFeedService.close();
    database.close();
  });
  async function join(username: string) {
    const cookie = await registerReader(app, username);
    const discover = (url: string) =>
      app.inject({
        method: "POST",
        url: "/api/feeds/discover",
        headers: { cookie },
        payload: { url },
      });
    async function preview(url: string) {
      const response = await discover(url);
      expect(response.json()).toMatchObject({ kind: "published" });
      return response.json<{ preview: FeedPreview }>().preview;
    }
    async function follow({ feedUrl }: FeedPreview) {
      const response = await app.inject({
        method: "POST",
        url: "/api/feeds",
        headers: { cookie },
        payload: { sourceKind: "published", feedUrl },
      });
      expect(response.statusCode).toBe(200);
      await services.refreshService.waitForIdle();
      return response.json<Feed>().id;
    }
    return { cookie, discover, preview, follow };
  }
  return { app, services, join, ...(await join("reader")) };
}

const news =
  '<rss version="2.0"><channel><title>Arts</title><link>https://example.test/</link><item><title>Jazz</title><guid>jazz</guid><link>https://example.test/jazz</link></item></channel></rss>';

async function serveJournal() {
  const paths: string[] = [];
  const home = await serve((request, response) => {
    paths.push(request.url ?? "");
    if (request.url === "/") {
      return response
        .writeHead(200, { "Content-Type": "text/html" })
        .end('<link rel="alternate" type="application/rss+xml" href="/news.xml">');
    }
    return response.writeHead(203, { "Content-Type": "application/rss+xml" }).end(news);
  });
  return { home, paths };
}

it("reports the server limit when it runs out of requests while finding a feed", async () => {
  const { home, paths } = await serveJournal();
  const { discover } = await startReader(1);
  // Only the first page fits in the budget. The alternate feed and a retry are both blocked.
  for (const address of [home, `${home}/news.xml`]) {
    const response = await discover(address);
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({
      code: "quota_exceeded",
      error: expect.stringContaining("outbound request limit"),
    });
  }
  expect(paths).toEqual(["/"]);
});

it("delivers a linked feed when its preview used the last available publisher request", async () => {
  const { home, paths } = await serveJournal();
  const {
    preview,
    follow,
    services: { database },
  } = await startReader(2);
  const feed = await preview(home);
  expect(feed.title).toBe("Arts");
  const id = await follow(feed);
  expect(paths).toEqual(["/", "/news.xml"]);
  expect(database.feeds.getFeed(1, id)).toMatchObject({
    totalCount: 1,
    lastHttpStatus: 203,
    lastError: null,
  });
});

it("lets another reader preview a shared edition by direct or linked address after the publisher budget is spent", async () => {
  const { home, paths } = await serveJournal();
  const first = await startReader(2);
  const edition = await first.preview(`${home}/news.xml`);
  await first.follow(edition);
  const second = await first.join("another-reader");
  const linked = await second.preview(home);
  expect(linked).toEqual(edition);
  expect(await second.preview(edition.feedUrl)).toEqual(linked);
  const id = await second.follow(linked);
  expect(first.services.database.feeds.getFeed(2, id)).toMatchObject({
    totalCount: 1,
    lastError: null,
  });
  expect(paths).toEqual(["/news.xml", "/"]);
});

it("checks the preview's edition on the first refresh of a direct feed", async () => {
  const tags: (string | undefined)[] = [];
  const address = await serve((request, response) => {
    const tag = request.headers["if-none-match"];
    tags.push(tag);
    if (tag === '"spring"') return response.writeHead(304).end();
    return response
      .writeHead(200, { "Content-Type": "application/rss+xml", ETag: '"spring"' })
      .end(news);
  });
  const {
    preview,
    follow,
    services: { database, refreshService },
  } = await startReader(10);
  const id = await follow(await preview(`${address}/feed`));
  refreshService.request([id]);
  await refreshService.waitForIdle();
  expect(tags).toEqual([undefined, '"spring"']);
  expect(database.feeds.getFeed(1, id)).toMatchObject({
    totalCount: 1,
    lastHttpStatus: 304,
    lastError: null,
  });
});

it("keeps both feeds when the reader follows the earlier of two previews first", async () => {
  const origin = await serve((request, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(
      request.url === "/music"
        ? news
        : news.replace("Arts", "Books").replaceAll("Jazz", "Novel").replaceAll("jazz", "novel"),
    );
  });
  const {
    preview,
    follow,
    services: { database },
  } = await startReader(2);
  const music = await preview(`${origin}/music`);
  const books = await preview(`${origin}/books`);
  const musicFeed = await follow(music);
  const bookFeed = await follow(books);
  const titles = (feedId: number) =>
    database.articles
      .listArticlePage(1, { state: "all", feedId })
      .articles.map(({ title }) => title);
  expect(titles(musicFeed)).toEqual(["Jazz"]);
  expect(titles(bookFeed)).toEqual(["Novel"]);
});

it("counts an RSS redirect before requesting the new address during discovery", async () => {
  const requests: string[] = [];
  const origin = await serve((request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/old") return response.writeHead(301, { Location: "/new.xml" }).end();
    return response.writeHead(200, { "Content-Type": "application/rss+xml" }).end(news);
  });
  const { discover } = await startReader(1);
  const response = await discover(`${origin}/old`);
  expect(response.statusCode).toBe(429);
  expect(requests).toEqual(["/old"]);
});

it("keeps a slow refresh and a feed preview within one download slot until the body arrives", async () => {
  let active = 0;
  let peak = 0;
  const origin = await serve((_request, response) => {
    peak = Math.max(peak, ++active);
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.write(news.slice(0, 20));
    setTimeout(() => {
      active--;
      response.end(news.slice(20));
    }, 150);
  });
  const { discover, services } = await startReader(2);
  const { refreshService, database } = services;
  const feed = database.feeds.createFeed(1, { feedUrl: `${origin}/following.xml` });
  refreshService.request([feed.id]);
  const preview = await discover(`${origin}/preview.xml`);
  await refreshService.waitForIdle();
  expect(preview.statusCode).toBe(200);
  expect(preview.json()).toMatchObject({ kind: "published", preview: { title: "Arts" } });
  expect(database.feeds.getFeed(1, feed.id)).toMatchObject({ totalCount: 1, lastError: null });
  expect(peak).toBe(1);
});

it.each([2, 3])(
  "charges each redirect to the web page request budget of %i",
  async (budget) => {
    const requests: string[] = [];
    const origin = await serve((request, response) => {
      requests.push(request.url ?? "");
      if (request.url === "/start") return response.writeHead(301, { Location: "/next" }).end();
      if (request.url === "/next") return response.writeHead(302, { Location: "/news" }).end();
      response.setHeader("Content-Type", "text/html");
      return response.end(
        '<title>News</title><link rel="icon" href="data:,"><main><article><a href="/jazz">Jazz night</a></article><article><a href="/dance">Dance night</a></article></main>',
      );
    });
    const { app, cookie } = await startReader(budget);
    const analyze = () =>
      app.inject({
        method: "POST",
        url: "/api/web-feeds/analyze",
        headers: { cookie },
        payload: { url: `${origin}/start` },
      });
    const response = await analyze();
    if (budget === 2) {
      expect(response.statusCode).toBe(429);
      expect(response.json()).toMatchObject({ code: "quota_exceeded" });
      expect(requests).toEqual(["/start", "/next"]);
    } else {
      expect(response.statusCode).toBe(200);
      expect(response.json().candidates).toMatchObject([{ itemCount: 2 }]);
      expect((await analyze()).statusCode).toBe(429);
      expect(requests).toEqual(["/start", "/next", "/news"]);
    }
  },
  15000,
);

it("defers a web feed's live connection during a publisher cooldown and reconnects afterward", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const requests: string[] = [];
  let posts = 2;
  const reports = () =>
    Array.from(
      { length: posts },
      (_, i) => `<article><a href="/news/${i}">Report ${i}</a></article>`,
    ).join("");
  let cooling = false;
  const updates = await serve((request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/live") {
      response.writeHead(503).end();
    } else if (cooling) {
      response.writeHead(429, { "Retry-After": "3600" }).end();
    } else {
      response
        .writeHead(200, { "Content-Type": "text/html" })
        .end(`<title>Updates</title><main>${reports()}</main>`);
    }
  });
  const newsPage = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" }).end(
      `<title>News</title><main>${reports()}</main>
      <script>new WebSocket("${updates.replace("http:", "ws:")}/live")</script>`,
    );
  });
  const { app, cookie, services } = await startReader(12);
  const { database, refreshService } = services;
  async function subscribe(pageUrl: string) {
    const response = await app.inject({
      method: "POST",
      url: "/api/feeds",
      headers: { cookie },
      payload: {
        sourceKind: "web",
        feedUrl: pageUrl,
        webConfig: {
          pageUrl,
          selectors: {
            item: "main > article",
            link: "a",
            title: "a",
            date: null,
            author: null,
            summary: null,
            image: null,
          },
        },
      },
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ id: number }>();
  }
  const feed = await subscribe(newsPage);
  const limited = await subscribe(`${updates}/updates`);
  expect(requests).toEqual(["/live", "/updates"]);
  cooling = true;
  refreshService.request([limited.id]);
  await refreshService.waitForIdle();
  expect(database.feeds.getFeed(1, limited.id)?.lastHttpStatus).toBe(429);
  posts = 3;
  refreshService.request([feed.id]);
  await refreshService.waitForIdle();
  expect(requests).toEqual(["/live", "/updates", "/updates"]);
  expect(database.feeds.getFeed(1, feed.id)).toMatchObject({ totalCount: 2, refreshing: false });

  vi.setSystemTime(Date.now() + 3_600_000);
  refreshService.request([feed.id]);
  await refreshService.waitForIdle();
  expect(requests).toEqual(["/live", "/updates", "/updates", "/live"]);
  expect(database.feeds.getFeed(1, feed.id)).toMatchObject({ totalCount: 3, lastError: null });
}, 15000);
