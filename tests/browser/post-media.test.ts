import { expect, it, onTestFinished } from "vitest";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { subscribeToFeed } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

const mural =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="blue"/></svg>';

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
      return response.writeHead(200, { "Content-Type": "image/svg+xml" }).end(mural);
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

it("opens a photo supplied only in several sizes and selects later pictures on demand", async () => {
  const requests: string[] = [];
  const source = await serve((request, response) => {
    requests.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "image/svg+xml" }).end(mural);
  });
  const reader = await startHostedReader();
  onTestFinished(() => reader.close());
  const page = await reader.reader("visitor");
  const { id } = await subscribeToFeed(reader.database, `${source}/arts.xml`, {
    title: "Exhibition",
    siteUrl: source,
    articles: [
      {
        externalId: "lights",
        title: "Winter light",
        url: `${source}/winter`,
        author: null,
        publishedAt: null,
        summary: "",
        imageUrl: null,
        feedContentHtml: `<img srcset="/detail.svg 640w, /full.svg 1600w" sizes="320px" alt="Mural">
        ${"<p>Along the river.</p>".repeat(240)}
        <picture><source media="(min-width: 800px)" srcset="/river.svg">
          <img alt="River" src="/fallback.svg"></picture>
        <picture><source srcset="/bridge.svg"><img alt="Bridge"></picture>`,
      },
    ],
  });
  await page.goto(`/feeds/${id}/all`);
  await page.getByRole("button", { name: "Open Winter light", exact: true }).click();
  const photo = page.getByRole("img", { name: "Mural" });
  await photo.evaluate((img: HTMLImageElement) => img.decode());
  expect(await photo.evaluate((img: HTMLImageElement) => img.currentSrc)).toBe(
    `${source}/detail.svg`,
  );
  const enlarge = page.getByRole("button", { name: "Enlarge image: Mural" });
  expect(await enlarge.isVisible()).toBe(true);
  await enlarge.press("Space");
  const viewer = page.getByRole("dialog", { name: "Image preview" });
  await viewer.waitFor();
  expect(requests).not.toContain("/river.svg");
  for (const [label, path] of [
    ["River", "/river.svg"],
    ["Bridge", "/bridge.svg"],
  ] as const) {
    await page.keyboard.press("ArrowRight");
    const image = viewer.getByRole("img", { name: label });
    await expect.poll(() => image.isVisible()).toBe(true);
    await image.evaluate((img: HTMLImageElement) => img.decode());
    expect(await image.evaluate((img: HTMLImageElement) => img.currentSrc)).toBe(source + path);
  }
  expect(requests).not.toContain("/fallback.svg");
});
