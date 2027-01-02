import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { backlogArticles, subscribeToFeed } from "../helpers/reader-backlog.js";
import { openTestReader } from "./hosted-reader.js";

const mural =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="blue"/></svg>';

it("offers link actions only on articles with a source URL", async () => {
  const host = await openTestReader();
  const page = await host.reader("links");
  const feed = await subscribeToFeed(host.database, "https://journal.test/feed", {
    title: "Journal",
    siteUrl: "https://journal.test",
    articles: backlogArticles("Journal", [
      { title: "Local bulletin", url: null },
      { title: "Privacy overview", url: `${host.origin}privacy` },
    ]),
  });
  await page.goto(`/feeds/${feed.id}/all`);
  await page.getByRole("button", { name: "Open Local bulletin" }).click();
  const next = page.getByRole("button", { name: /^Next article/ });
  await next.waitFor();
  const name = /^(Copy article link|Open article source)/;
  expect(await page.getByRole("button", { name }).count()).toBe(0);

  await page.setViewportSize({ width: 320, height: 600 });
  const more = page.getByRole("button", { name: "More article actions" });
  await more.click();
  await page.getByRole("menuitem", { name: /^Mark as/ }).waitFor();
  const links = page.getByRole("menuitem", { name });
  expect(await links.count()).toBe(0);
  await page.keyboard.press("Escape");
  await next.click();
  await page.getByRole("heading", { name: "Privacy overview" }).waitFor();
  await more.click();
  await links.first().waitFor();
  expect(await links.count()).toBe(2);
});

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
  const reader = await openTestReader({ fetchSource: fetchFrom(publisher) });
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

it("requests an unavailable post photo once and loads it when the reader retries", async ({
  expect,
}) => {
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

it("navigates the photos inside the post when J follows Enter immediately", async ({ expect }) => {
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

async function openArticle(feedContentHtml: string) {
  const requests: string[] = [];
  const source = await serve((request, response) => {
    requests.push(request.url ?? "");
    if (request.url === "/film.mp4") {
      const film = readFileSync(new URL("../fixtures/article-video.mp4", import.meta.url));
      return response.writeHead(200, { "Content-Type": "video/mp4" }).end(film);
    }
    if (request.url === "/visit")
      return response
        .writeHead(200, { "Content-Type": "text/html" })
        .end("<title>Original edition</title>");
    return response.writeHead(200, { "Content-Type": "image/svg+xml" }).end(mural);
  });
  const reader = await openTestReader();
  reader.database.settings.updateSettings(1, { singleKeyShortcuts: true });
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
        feedContentHtml,
      },
    ],
  });
  await page.goto(`/feeds/${id}/all`);
  await page.getByRole("button", { name: "Open Winter light", exact: true }).click();
  return { page, source, requests };
}

it("keeps a distant paragraph in view after jumping past short passages", async ({ expect }) => {
  const { page } = await openArticle(
    Array.from({ length: 220 }, (_, i) => `<p>Field note ${i + 1}.</p>`).join(""),
  );
  const paragraph = page.getByText("Field note 166.", { exact: true });
  const drift = await paragraph.evaluate(async (line) => {
    await document.fonts.ready;
    const pane = line.closest<HTMLElement>(".article-swipe-layer");
    if (!pane) throw new Error("Missing article");
    const middle = pane.getBoundingClientRect().top + pane.clientHeight / 2;
    pane.scrollTop += line.getBoundingClientRect().top - middle;
    // Text above the destination can change height over several frames.
    let distance = 0;
    for (let frame = 0; frame < 12; frame++) {
      await new Promise(requestAnimationFrame);
      distance = Math.max(distance, Math.abs(line.getBoundingClientRect().top - middle));
    }
    return distance;
  });
  expect(drift).toBeLessThan(2);
});

it("scrolls a wide price list with the arrow keys and skips the publisher's link grid", async ({
  expect,
}) => {
  const { page } = await openArticle(`<table>
    <tr><td><a href="/news">News</a></td><td><a href="/reviews">Reviews</a></td></tr>
    <tr><td><a href="/jobs">Jobs</a></td><td><a href="/about">About</a></td></tr>
  </table>
  <table>
    <tr><td><a href="/daily">Daily</a></td><td><strong>$3</strong></td><td>DAILY_CROSSWORD_SUBSCRIPTION_2026</td></tr>
    <tr><td><a href="/weekly">Weekly</a></td><td><strong>$5</strong></td><td>WEEKLY_PUZZLES_SUBSCRIPTION_2026</td></tr>
  </table>`);
  await page.setViewportSize({ width: 320, height: 800 });
  const prices = page.getByRole("region", { name: "Scrollable table" });
  await prices.waitFor();
  expect(await prices.count()).toBe(1);
  expect(await page.getByRole("link", { name: "Jobs", exact: true }).isVisible()).toBe(true);
  expect(await prices.textContent()).toContain("Weekly$5");
  await page.getByRole("link", { name: "About", exact: true }).focus();
  await page.keyboard.press("Tab");
  expect(await prices.evaluate((table) => table === document.activeElement)).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => prices.evaluate((table) => table.scrollLeft)).toBeGreaterThan(0);
});

it("plays a focused video with Space without scrolling the article past it", async ({ expect }) => {
  const { page } = await openArticle(
    `<video src="/film.mp4" controls></video>${"<p>Text below the video.</p>".repeat(50)}`,
  );
  const video = page.locator("video");
  await video.focus();
  const top = () => video.evaluate((element) => element.getBoundingClientRect().top);
  const position = await top();
  await page.keyboard.press("Space");
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.paused))
    .toBe(false);
  expect(await top()).toBe(position);
});

it("opens a photo supplied only in several sizes and selects later pictures on demand", async ({
  expect,
}) => {
  const { page, source, requests } =
    await openArticle(`<img srcset="/detail.svg 640w, /full.svg 1600w" sizes="320px" alt="Mural">
        ${"<p>Along the river.</p>".repeat(240)}
        <picture><source media="(min-width: 800px)" srcset="/river.svg">
          <img alt="River" src="/fallback.svg"></picture>
        <picture><source srcset="/bridge.svg"><img alt="Bridge"></picture>`);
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

it("follows a linked photo's caption with Enter and enlarges just the image on click", async ({
  expect,
}) => {
  const { page, source } = await openArticle(
    '<p><a href="/visit"><img src="/gallery.svg" alt="Mural">Visit the gallery</a></p>',
  );
  const link = page.getByRole("link", { name: /Visit the gallery/ });
  await link.press("Enter");
  const visit = () =>
    page
      .context()
      .pages()
      .find((tab) => tab.url() === `${source}/visit`);
  await expect.poll(visit).toBeDefined();
  await visit()?.close();
  await link.getByRole("img").click();
  const viewer = page.getByRole("dialog", { name: "Image preview" });
  await expect.poll(() => viewer.getByRole("img", { name: "Mural" }).isVisible()).toBe(true);
});

it("enlarges a photo in a footnote preview and returns to the reference", async ({ expect }) => {
  const { page } = await openArticle(
    `<p>Gallery plan<sup><a href="#fn:1">1</a></sup></p>
       <ol><li id="fn:1"><p>North entrance.<img src="/gallery.svg" alt="Plan"></p></li></ol>`,
  );
  const reference = page.getByRole("link", { name: "1", exact: true });
  await reference.hover();
  const preview = page.getByRole("dialog", { name: "Footnote 1" });
  await preview.getByRole("button", { name: "Enlarge image: Plan" }).click();
  const viewer = page.getByRole("dialog", { name: "Image preview" });
  await expect.poll(() => viewer.getByRole("img", { name: "Plan" }).isVisible()).toBe(true);
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "hidden" });
  await expect.poll(() => reference.evaluate((link) => document.activeElement === link)).toBe(true);
});

it("starts at the first line of an endnote longer than the screen", async ({ expect }) => {
  const { page } = await openArticle(
    `<p>Site history<sup><a href="#fn:1">1</a></sup></p>
       ${"<p>More about the gallery.</p>".repeat(30)}
       <ol><li id="fn:1"><p>Sources in date order.</p>
         ${"<p>Notes from the exhibition archive.</p>".repeat(30)}</li></ol>`,
  );
  await page.setViewportSize({ width: 360, height: 640 });
  const reference = page.getByRole("link", { name: "1", exact: true });
  await reference.press("Enter");
  const marker = page.getByRole("link", { name: "1. Return to text" });
  await expect
    .poll(() =>
      marker.evaluate((link) => {
        const rect = link.getBoundingClientRect();
        return (
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === link
        );
      }),
    )
    .toBe(true);
  await marker.click();
  expect(await reference.evaluate((link) => document.activeElement === link)).toBe(true);
});

it("copies code from a footnote preview before visiting the endnote", async ({ expect }) => {
  const { page } = await openArticle(
    `<p>Query the exhibition index.<sup><a href="#fn:1">1</a></sup></p>
      <ol><li id="fn:1"><pre><code>SELECT title FROM exhibits</code></pre></li></ol>`,
  );
  await page.context().grantPermissions(["clipboard-write"]);
  await page.getByRole("link", { name: "1", exact: true }).hover();
  const preview = page.getByRole("dialog", { name: "Footnote 1" });
  const button = preview.getByRole("button", { name: "Copy code" });
  await button.click();
  await expect.poll(() => button.getByRole("status").innerText()).toBe("Copied");
});

it("keeps an equation visible while moving between two references to the same footnote", async ({
  expect,
}) => {
  const { page } = await openArticle(
    String.raw`<p>First sketch<sup><a href="#fn:1">1</a></sup> and a later sketch by the same artist<sup><a href="#fn:1">1</a></sup></p>
      <ol><li id="fn:1">Area \(x^2\)</li></ol>`,
  );
  const references = page.getByRole("link", { name: "1", exact: true });
  const preview = page.getByRole("dialog", { name: "Footnote 1" });
  await references.first().hover();
  const equation = preview.getByRole("math");
  await expect.poll(() => equation.isVisible(), { timeout: 5000 }).toBe(true);
  const start = await preview.boundingBox();
  await references.last().hover();
  await expect.poll(async () => (await preview.boundingBox())?.x).toBeGreaterThan(start?.x ?? 0);
  expect(await equation.isVisible()).toBe(true);
});
