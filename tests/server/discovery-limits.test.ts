import { expect, it, onTestFinished } from "vitest";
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
    await services.webFeedService.close();
    database.close();
  });
  const cookie = await registerReader(app);
  return { app, cookie };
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
