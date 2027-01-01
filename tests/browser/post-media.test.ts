import { expect, it, onTestFinished } from "vitest";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { startHostedReader } from "./hosted-reader.js";

it("requests an unavailable post photo once and loads it when the reader retries", async () => {
  let available = false;
  let lookups = 0;
  const publisher = await serve((request, response) => {
    if (request.url === "/arts.xml") {
      return response
        .writeHead(200, { "Content-Type": "application/rss+xml" })
        .end(
          '<rss version="2.0"><channel><title>Arts</title><link>https://arts.test</link><item><title>New mural</title><link>https://t.me/readerchannel/41</link><description>Art walk</description></item></channel></rss>',
        );
    }
    if (request.url === "/mural.svg") {
      return response
        .writeHead(200, { "Content-Type": "image/svg+xml" })
        .end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="blue"/></svg>',
        );
    }
    if (!request.url?.startsWith("/readerchannel/41?")) return response.writeHead(404).end();
    lookups++;
    if (!available) return response.writeHead(503).end();
    return response.writeHead(200, { "Content-Type": "text/html" }).end(
      `<div class="tgme_widget_message" data-post="readerchannel/41">
      <a class="tgme_widget_message_photo_wrap" style="background-image:url('${publisher}/mural.svg')"></a>
      </div>`,
    );
  });
  const reader = await startHostedReader({ fetchSource: fetchFrom(publisher) });
  onTestFinished(() => reader.close());
  const page = await reader.reader("visitor", { width: 360, height: 800 });
  const feedUrl = `${publisher}/arts.xml`;
  const preview = await page.request.post("/api/feeds/discover", { data: { url: feedUrl } });
  expect(preview.status()).toBe(200);
  const added = await page.request.post("/api/feeds", {
    data: { sourceKind: "published", feedUrl },
  });
  expect(added.status()).toBe(200);
  const { id } = await added.json();
  await page.goto(`/feeds/${id}/all`);
  await page.getByRole("button", { name: "Open New mural", exact: true }).click();
  const error = page.getByRole("alert").filter({ hasText: "Telegram media" });
  await error.waitFor({ timeout: 12000 });
  expect(lookups).toBe(1);
  available = true;
  await error.getByRole("button", { name: "Try again" }).click();
  const photo = page
    .getByRole("button", { name: /Enlarge image: Telegram post image/ })
    .locator("img");
  await photo.waitFor();
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(640);
  expect(lookups).toBe(2);
}, 20000);
