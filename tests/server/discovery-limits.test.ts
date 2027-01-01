import { expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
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
    authService: new AuthService(database.auth, 20, { registrationMode: "open", maxAccounts: 1 }),
  });
  onTestFinished(async () => {
    await app.close();
    await services.refreshService.stop();
    await services.webFeedService.close();
    database.close();
  });
  const cookie = await registerReader(app);
  return { app, cookie, services };
}

it("reports the server limit when it runs out of requests while finding a feed", async () => {
  const requests: string[] = [];
  const url = await serve((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("Content-Type", "text/html");
    response.end(
      '<!doctype html><link rel="alternate" type="application/rss+xml" href="/news.xml"><title>Updates</title>',
    );
  });
  const { app, cookie } = await startReader(1);
  // Only the first page fits in the budget. The alternate feed and a retry are both blocked.
  for (const address of [url, `${url}/news.xml`]) {
    const response = await app.inject({
      method: "POST",
      url: "/api/feeds/discover",
      headers: { cookie },
      payload: { url: address },
    });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({
      code: "quota_exceeded",
      error: expect.stringContaining("outbound request limit"),
    });
  }
  expect(requests).toEqual(["/"]);
});

const news =
  '<rss version="2.0"><channel><title>Arts</title><link>https://example.test/</link><item><title>Jazz</title><guid>jazz</guid><link>https://example.test/jazz</link></item></channel></rss>';

it("counts an RSS redirect before requesting the new address during discovery", async () => {
  const requests: string[] = [];
  const origin = await serve((request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/old") return response.writeHead(301, { Location: "/new.xml" }).end();
    return response.writeHead(200, { "Content-Type": "application/rss+xml" }).end(news);
  });
  const { app, cookie } = await startReader(1);
  const response = await app.inject({
    method: "POST",
    url: "/api/feeds/discover",
    headers: { cookie },
    payload: { url: `${origin}/old` },
  });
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
  const { app, cookie, services } = await startReader(2);
  const { refreshService, database } = services;
  const feed = database.feeds.createFeed(1, { feedUrl: `${origin}/following.xml` });
  refreshService.request([feed.id]);
  const preview = await app.inject({
    method: "POST",
    url: "/api/feeds/discover",
    headers: { cookie },
    payload: { url: `${origin}/preview.xml` },
  });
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
