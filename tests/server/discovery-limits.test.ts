import { expect, it, onTestFinished } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { serve } from "../helpers/publisher.js";
import { registerReader } from "../helpers/session.js";

it("reports the server limit when it runs out of requests while finding a feed", async () => {
  const requests: string[] = [];
  const url = await serve((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("Content-Type", "text/html");
    response.end(
      '<!doctype html><link rel="alternate" type="application/rss+xml" href="/news.xml"><title>Updates</title>',
    );
  });
  const database = new AppDatabase(":memory:", 20, serverPolicy({ outboundRequestsPerDay: 1 }));
  const services = createApplicationServices({
    database,
    credentialCipher: null,
    feedFetcher: fetch,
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
