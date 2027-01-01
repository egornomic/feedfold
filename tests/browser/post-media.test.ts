import { expect, it, onTestFinished } from "vitest";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { startHostedReader } from "./hosted-reader.js";

async function photoJournal() {
  let available = false;
  let lookups = 0;
  const publisher = await serve((request, response) => {
    if (request.url === "/arts.xml") {
      return response.writeHead(200, { "Content-Type": "application/rss+xml" }).end(
        `<rss version="2.0"><channel><title>Arts</title><link>https://arts.test</link>
            <item><title>New mural</title><link>https://t.me/readerchannel/41</link>
              <pubDate>Mon, 14 Dec 2026 12:00:00 GMT</pubDate><description>Art walk</description></item>
            <item><title>Winter light</title><link>https://arts.test/winter</link>
              <pubDate>Sun, 13 Dec 2026 12:00:00 GMT</pubDate></item>
          </channel></rss>`,
      );
    }
    if (request.url?.startsWith("/mural.svg")) {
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
      <a class="tgme_widget_message_video_player"><video src="${publisher}/short.mp4"></video></a>
      <a class="tgme_widget_message_photo_wrap" style="background-image:url('${publisher}/mural.svg?detail')"></a>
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
  reader.database.settings.updateSettings(1, { singleKeyShortcuts: true });
  async function openPost() {
    await page.goto(`/feeds/${id}/all`);
    await page.getByRole("button", { name: "Open New mural", exact: true }).click();
  }
  return {
    page,
    openPost,
    lookups: () => lookups,
    publish() {
      available = true;
    },
  };
}

it("requests an unavailable post photo once and loads it when the reader retries", async () => {
  const { page, openPost, lookups, publish } = await photoJournal();
  await openPost();
  const error = page.getByRole("alert").filter({ hasText: "Telegram media" });
  await error.waitFor({ timeout: 12000 });
  expect(lookups()).toBe(1);
  publish();
  await error.getByRole("button", { name: "Try again" }).click();
  const photo = page
    .getByRole("button", { name: /Enlarge image: Telegram post image 1 of 3/ })
    .locator("img");
  await photo.waitFor();
  await expect
    .poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(640);
  expect(lookups()).toBe(2);
}, 20000);

it("navigates the photos inside the post when J follows Enter immediately", async () => {
  const { page, openPost, publish } = await photoJournal();
  publish();
  await openPost();
  const viewer = page.getByRole("dialog", { name: "Image preview" });
  const image = (number: number) =>
    viewer.getByRole("img", { name: `Telegram post image ${number} of 2` });
  // The video between the photos is not part of the gallery.
  for (const { thumbnail, next, previous } of [
    { thumbnail: 3, next: 1, previous: 2 },
    { thumbnail: 1, next: 2, previous: 1 },
  ]) {
    const button = page.getByRole("button", {
      name: `Enlarge image: Telegram post image ${thumbnail} of 3`,
    });
    await button.focus();
    const article = page.url();
    await page.keyboard.down("Enter");
    await page.keyboard.press("j");
    await page.keyboard.up("Enter");
    await expect.poll(() => image(next).isVisible()).toBe(true);
    await page.keyboard.press("k");
    await image(previous).waitFor();
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });
    await expect
      .poll(() => button.evaluate((element) => element === document.activeElement))
      .toBe(true);
    expect(page.url()).toBe(article);
  }
}, 15000);
