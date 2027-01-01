import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";

it("disconnects the publisher's live updates after collecting the web feed", async () => {
  const database = new AppDatabase(":memory:");
  const { webFeedService } = createApplicationServices({
    database,
    credentialCipher: null,
    webFeed: {
      publicAddressResolver: async () => ({ address: "127.0.0.1", family: 4 }),
      settleQuietMs: 80,
      settleTimeoutMs: 1000,
    },
  });
  afterTest(async () => {
    await webFeedService.close();
    database.close();
  });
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
  const news = await webFeedService.analyze(1, origin.replace("127.0.0.1", "press.test"));
  expect(news.candidates.some(({ itemCount }) => itemCount === 3)).toBe(true);
  expect(started).toBe(1);
  await expect.poll(() => ended, { timeout: 1600 }).toBe(1);
}, 15000);
