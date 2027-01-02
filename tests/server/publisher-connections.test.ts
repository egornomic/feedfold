import { type Browser, chromium } from "playwright-core";
import { expect, it } from "vitest";
import type { FeedReadError } from "../../src/server/features/feeds/error.js";
import { WebFeedService } from "../../src/server/features/feeds/web/service.js";
import { savedArticleConfig, serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";

function newsPage(headline: string) {
  return `<!doctype html><title>Recovery</title><main>
    <article><a href="/one">${headline}</a></article>
    <article><a href="/two">Two</a></article>
  </main>`;
}

it("rejects private-network pages before sending a request", async () => {
  let requests = 0;
  const origin = await serve((_request, response) => {
    requests += 1;
    response.writeHead(200, { "Content-Type": "text/html" }).end(newsPage("Private news"));
  });
  const service = new WebFeedService();
  afterTest(() => service.close());

  await expect(service.analyze(1, `${origin}/private`)).rejects.toMatchObject({
    kind: "inaccessible",
  } satisfies Partial<FeedReadError>);
  expect(requests).toBe(0);
});

it("loads new headlines after the shared browser disconnects", async () => {
  let headline = "Morning edition";
  const baseUrl = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(newsPage(headline));
  });
  let browser: Browser | undefined;
  const service = new WebFeedService({
    allowPrivateNetworks: true,
    browserFactory: async () => {
      browser = await chromium.launch();
      return browser;
    },
    settleQuietMs: 100,
    settleTimeoutMs: 500,
  });
  afterTest(() => service.close());

  const config = savedArticleConfig(baseUrl);
  const first = await service.extract(config);
  expect(first.parsed.articles[0]?.title).toBe("Morning edition");
  if (!browser) throw new Error("The publisher did not open in Chromium");
  await browser.close();
  headline = "Evening edition";

  const next = await service.extract(config);
  expect(next.parsed.articles[0]?.title).toBe("Evening edition");
});

it("disconnects the publisher's live updates after collecting the web feed", async () => {
  const reader = new WebFeedService({
    publicAddressResolver: async () => ({ address: "127.0.0.1", family: 4 }),
    settleQuietMs: 80,
    settleTimeoutMs: 1000,
  });
  afterTest(() => reader.close());
  let started = 0;
  let ended = 0;
  const origin = await serve((request, response) => {
    if (request.url === "/updates") {
      started++;
      response.on("close", () => {
        ended++;
      });
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write("data: live\n\n");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<!doctype html><title>Press</title>
      <main><ul>
        <li><a href="/press/1">Journal meeting</a></li>
        <li><a href="/press/2">Evening edition</a></li>
        <li><a href="/press/3">Daily round-up</a></li>
      </ul></main>
      <script>const feed = new EventSource('/updates');</script>`);
  });
  const news = await reader.analyze(1, origin.replace("127.0.0.1", "press.test"));
  expect(news.candidates.some(({ itemCount }) => itemCount === 3)).toBe(true);
  expect(started).toBe(1);
  await expect.poll(() => ended, { timeout: 1600 }).toBe(1);
}, 15000);
