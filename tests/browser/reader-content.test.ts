import { describe, it } from "vitest";
import { cleanArticleHtml } from "../../src/server/content/html.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { getReader, settle } from "./reader-browser-fixture.js";

function seedArticle(title: string, html: string, url?: string) {
  const { database, origin } = getReader();
  const sample = seedReaderBacklog(database, title, 1);
  const { id } = database.connection
    .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ? RETURNING id")
    .get(cleanArticleHtml(html, url ?? origin), sample.articles[0]?.title) as { id: number };
  return `${origin}articles/${id}`;
}

describe("Article content", () => {
  it("keeps a footnote steady as its image loads and follows both links in the open article", async () => {
    const { expect, holdResponse, open } = getReader();
    const url = seedArticle(
      "Notes",
      `<p>Before<br>First claim<sup><a href="#fn:1">1</a></sup>.<br>After</p>
      ${"<p>More text.</p>".repeat(50)}
      <ol><li><p>A <em>useful</em> detail.<img src="/delayed-image.svg?note" alt=""> <a href="#fnref:1">↩</a></p></li></ol>`,
    );
    const page = await open("magazine");
    try {
      const photo = holdResponse("/delayed-image.svg?note");
      await page.goto(url);
      const reference = page.getByRole("link", { name: "1", exact: true });
      const preview = page.getByRole("dialog", { name: "Footnote 1" });
      await reference.hover();
      await preview.waitFor();
      expect((await preview.innerText()).trim()).toBe("A useful detail.");
      expect(await photo.ready).toBe(200);
      const before = await preview.boundingBox();
      photo.release();
      await expect
        .poll(() =>
          preview.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth),
        )
        .toBeGreaterThan(0);
      expect(await preview.boundingBox()).toEqual(before);
      await page.mouse.move(0, 0);
      await preview.waitFor({ state: "hidden" });
      await reference.click();
      const back = page.getByRole("link", { name: "Return to reference 1" });
      await expect
        .poll(() =>
          back.evaluate((a) => {
            const note = a.closest("li");
            const rect = a.getBoundingClientRect();
            return (
              note === document.activeElement &&
              !!note?.querySelector("img")?.naturalWidth &&
              rect.top >= 0 &&
              rect.bottom <= innerHeight
            );
          }),
        )
        .toBe(true);
      await back.click();
      await expect.poll(() => reference.evaluate((a) => a === document.activeElement)).toBe(true);
      const highlight = page.locator(".footnote-return");
      const line = await highlight.boundingBox();
      const paragraph = await page.getByText("First claim").boundingBox();
      if (!line || !paragraph) throw new Error("Missing return highlight");
      expect(line.y).toBeCloseTo(paragraph.y + paragraph.height / 3, 0);
      expect(line.height).toBeCloseTo(paragraph.height / 3, 0);
      expect(line.width).toBeCloseTo(paragraph.width, 0);
      await highlight.waitFor({ state: "hidden" });
      expect(page.url()).toBe(url);
    } finally {
      await page.close();
    }
  });

  it("lets a reader select text and follow a link in the footnote preview", async () => {
    const { expect, open, origin } = getReader();
    const url = seedArticle(
      "Interactive notes",
      `<p>Read the claim<sup id="claim"><a href="#source">1</a></sup>.</p>
      <ol><li id="source"><p>Details from the <a href="/player">original source</a>.
      <a href="#claim">↩</a></p></li></ol>`,
    );
    const page = await open("magazine");
    try {
      await page.goto(url);
      const reference = page.getByRole("link", { name: "1", exact: true });
      const preview = page.getByRole("dialog", { name: "Footnote 1" });
      const link = preview.getByRole("link", { name: "original source" });
      await reference.hover();
      await preview.getByText("Details from").dblclick({ position: { x: 8, y: 8 } });
      expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe("Details");
      const [source] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      expect(source.url()).toBe(`${origin}player`);
      await source.close();
      await page.mouse.move(0, 0);
      await preview.waitFor({ state: "hidden" });
      await page.keyboard.press("Tab");
      await reference.focus();
      await preview.waitFor();
      await page.keyboard.press("Tab");
      expect(await link.evaluate((a) => a === document.activeElement)).toBe(true);
      await page.keyboard.press("Shift+Tab");
      expect(await reference.evaluate((a) => a === document.activeElement)).toBe(true);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "hidden" });
      expect(await reference.evaluate((a) => a === document.activeElement)).toBe(true);
      expect(page.url()).toBe(url);
    } finally {
      await page.close();
    }
  });

  it("aligns standalone footnotes with the first line and returns from the last paragraph", async () => {
    const { expect, open } = getReader();
    const url = seedArticle(
      "Aligned notes",
      `<p>First<sup><a id="one" href="#first">1</a></sup> and second<a id="two" href="#second">2</a>.</p>
      <div id="first"><p><a href="#one">1</a></p><div><p>First line</p><p>Last paragraph</p></div></div>
      <div><a id="second" href="#two">2</a><div><p>Second note</p></div></div>`,
    );
    const page = await open("magazine");
    try {
      await page.goto(url);
      const items = page.locator(".article-content ol > li");
      await items.first().waitFor();
      const offsets = await items.evaluateAll((notes) =>
        notes.map((note) => {
          const first = note.querySelector("p");
          if (!first) throw new Error("Missing footnote text");
          return first.getBoundingClientRect().top - note.getBoundingClientRect().top;
        }),
      );
      expect(offsets).toEqual([0, 0]);
      const back = page
        .getByText("Last paragraph")
        .getByRole("link", { name: "Return to reference 1" });
      expect(await back.innerText()).toBe("↩");
      await back.click();
      const reference = page.getByRole("link", { name: "1", exact: true });
      expect(await reference.evaluate((a) => a === document.activeElement)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it("separates adjacent footnotes and opens each source independently", async () => {
    const { expect, open } = getReader();
    const url = seedArticle(
      "Adjacent notes",
      `<p>First claim.<sup><a href="#one">1</a></sup><sup><a href="#two">2</a></sup>
      Second claim.<sup><a href="#three">3</a></sup></p>
      <ol><li id="one">First source</li><li id="two">Second source</li><li id="three">Third source</li></ol>`,
    );
    const page = await open("magazine");
    try {
      await page.goto(url);
      const paragraph = page.getByText("First claim");
      expect((await paragraph.innerText()).replace(/\s+/g, " ")).toBe(
        "First claim.1, 2 Second claim.3",
      );
      for (const [index, source] of ["First source", "Second source"].entries()) {
        const reference = paragraph.getByRole("link").nth(index);
        await reference.click();
        const note = page.getByRole("listitem").filter({ hasText: source });
        expect(await note.evaluate((item) => item === document.activeElement)).toBe(true);
        await note.getByRole("link", { name: /Return to text/ }).click();
        expect(await reference.evaluate((a) => a === document.activeElement)).toBe(true);
      }
    } finally {
      await page.close();
    }
  });

  it("numbers notes per article and returns from a clickable label to the reference the reader followed", async () => {
    const { expect, open } = getReader();
    const url = seedArticle(
      "References",
      `<p>First claim<a id="here" href="#detail">11</a>.
      Second claim<sup id="first"><a href="#sources%3Athree">a</a></sup>.
      Third claim<sup id="other"><a href="#sources%3Athree">a</a></sup>.
      Fourth claim<a href="/essay#extra" title="A &lt;strong&gt;short&lt;/strong&gt; note"><sup>12</sup></a>.</p>
      <div><a id="detail" href="#here">11</a><div><p>First note</p></div></div>
      <ol><li id="sources:three">Shared source <a href="#first">↩</a></li></ol>`,
      "https://example.test/essay?utm_source=rss",
    );
    const page = await open("magazine");
    try {
      await page.goto(url);
      const paragraph = page.getByText("First claim", { exact: false }).first();
      await expect
        .poll(() =>
          paragraph.evaluate((p) => {
            const height = p.getBoundingClientRect().height;
            const lineHeight = parseFloat(getComputedStyle(p).lineHeight);
            return height - Math.round(height / lineHeight) * lineHeight;
          }),
        )
        .toBeCloseTo(0, 0);
      const links = paragraph.getByRole("link");
      expect(await links.allTextContents()).toEqual(["1", "a", "a", "2"]);
      const preview = page.getByRole("dialog", { name: /Footnote/ });
      for (const [index, text] of [
        "First note",
        "Shared source",
        "Shared source",
        "A short note",
      ].entries()) {
        await links.nth(index).hover();
        await preview.waitFor();
        expect((await preview.innerText()).trim()).toBe(text);
        await page.mouse.move(0, 0);
        await preview.waitFor({ state: "hidden" });
      }
      const markers = page.getByRole("link", { name: /Return to text/ });
      expect(await markers.allTextContents()).toEqual(["1.", "a.", "2."]);
      await markers.first().click();
      expect(await links.first().evaluate((a) => a === document.activeElement)).toBe(true);
      const repeated = links.nth(2);
      await repeated.click();
      await markers.nth(1).click();
      expect(await repeated.evaluate((a) => a === document.activeElement)).toBe(true);
      await repeated.click();
      await page.getByRole("link", { name: "Return to reference a" }).click();
      expect(await repeated.evaluate((a) => a === document.activeElement)).toBe(true);
      expect(page.url()).toBe(url);
    } finally {
      await page.close();
    }
  });

  for (const [context, start, end] of [
    ["plain text", "", ""],
    ["nested list", "<ul><li>Intro<ul><li>", "</li></ul></li></ul>"],
    ["table", "<table><tr><td>", "</td></tr></table>"],
  ] as const) {
    it(`resumes an opened article at the same paragraph in ${context} after a reload and resize`, async () => {
      const { database, expect, open, origin } = getReader();
      const sample = seedReaderBacklog(database, `Long essay ${context}`, 1);
      const paragraphs = Array.from(
        { length: 60 },
        (_, i) => `<p>Section ${i}. ${"An essay with many lines of text. ".repeat(9)}</p>`,
      ).join("");
      const { id } = database.connection
        .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ? RETURNING id")
        .get(start + paragraphs + end, sample.articles[0]?.title) as { id: number };
      const page = await open("magazine");
      try {
        await page.goto(`${origin}articles/${id}`);
        const pane = page.locator(".article-swipe-layer.is-active");
        const paragraph = pane.locator(".article-content p").nth(28);
        const offset = () =>
          paragraph.evaluate((p) => {
            const reader = p.closest(".article-swipe-layer");
            if (!reader) throw new Error("Missing reader");
            return Math.abs(p.getBoundingClientRect().top - reader.getBoundingClientRect().top);
          });
        await paragraph.evaluate((p) => p.scrollIntoView({ block: "start" }));
        await expect.poll(offset).toBeLessThan(2);
        await page.reload();
        await paragraph.waitFor();
        await expect.poll(offset).toBeLessThan(2);
        await page.goto(`${origin}feeds/${sample.feed.id}/all`);
        await page.setViewportSize({ width: 420, height: 800 });
        await page.goto(`${origin}articles/${id}`);
        await paragraph.waitFor();
        await expect.poll(offset).toBeLessThan(2);
        await pane.evaluate((node) => {
          node.scrollTop = 0;
        });
        await page.reload();
        await paragraph.waitFor();
        expect(await pane.evaluate((node) => node.scrollTop)).toBe(0);
      } finally {
        await page.close();
      }
    });
  }

  it("resumes the full text after changing articles and clears the position at the end", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Full essays", 2);
    const full = "<p>Extracted paragraph.</p>".repeat(80);
    database.connection
      .prepare(
        "UPDATE articles SET content_html = ?, extraction_status = 'complete' WHERE title = ?",
      )
      .run(full, sample.articles[0]?.title);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.getByRole("button", { name: `Open ${sample.articles[0]?.title}` }).click();
      await page.getByRole("button", { name: /Show full article/ }).click();
      const pane = page.locator(".article-swipe-layer.is-active");
      const position = () => pane.evaluate((node) => node.scrollTop);
      const paragraph = pane.getByText("Extracted paragraph.", { exact: true }).nth(24);
      await paragraph.waitFor();
      await pane.evaluate((node) => {
        node.scrollTop = 1370;
      });
      const offset = () => paragraph.evaluate((p) => p.getBoundingClientRect().top);
      const before = await offset();
      await page.getByRole("button", { name: "Next article (J)", exact: true }).click();
      await pane.getByText("Introduction 1.", { exact: true }).waitFor();
      expect(await position()).toBe(0);
      await page.getByRole("button", { name: "Previous article (K)", exact: true }).click();
      await paragraph.waitFor();
      await expect.poll(async () => Math.abs((await offset()) - before)).toBeLessThan(2);
      await page.reload();
      await paragraph.waitFor();
      await expect.poll(async () => Math.abs((await offset()) - before)).toBeLessThan(2);
      await pane.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await page.reload();
      await pane.locator(".article-content").waitFor();
      expect(await position()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("keeps a missing thumbnail's placeholder on a quick return to a feed", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Photo updates", 2);
    const other = seedReaderBacklog(database, "Local updates", 1);
    const missing = `${origin}test-media/missing-cover.png`;
    const setCover = database.connection.prepare(
      "UPDATE articles SET image_url = ? WHERE title = ?",
    );
    setCover.run(missing, sample.articles[0]?.title);
    setCover.run(`${origin}delayed-image.svg`, sample.articles[1]?.title);
    const page = await open("magazine");
    try {
      let attempts = 0;
      page.on("request", (request) => {
        if (request.url() === missing) attempts++;
      });
      for (const feed of [sample.feed, other.feed, sample.feed]) {
        await page.locator(`.feed-nav-item[data-management-feed-id="${feed.id}"]`).click();
        await page.getByText(`${feed.title} 0000`, { exact: true }).waitFor();
        if (feed === sample.feed) {
          await page.locator(".article-card-image-placeholder").waitFor();
          await page.locator('.article-card-image[data-status="loaded"]').waitFor();
        }
      }
      expect(attempts).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("opens a photo below the first screen without jumping back to the heading", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Photo essay", 1);
    const html = `${"<p>Introduction</p>".repeat(24)}<figure><img src="${origin}delayed-image.svg" alt="Landscape"></figure>`;
    database.connection
      .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ?")
      .run(html, sample.articles[0]?.title);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.locator(".article-open-button").first().click();
      const image = page.getByRole("img", { name: "Landscape" });
      await image.scrollIntoViewIfNeeded();
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(800);
      const position = () =>
        page.locator(".article-swipe-layer.is-active").evaluate((element) => element.scrollTop);
      const before = await position();
      expect(before).toBeGreaterThan(0);
      await image.click();
      await page.getByRole("dialog", { name: "Image preview" }).waitFor();
      await page.keyboard.press("Escape");
      await settle(page);
      expect(Math.abs((await position()) - before)).toBeLessThan(2);
    } finally {
      await page.close();
    }
  });

  it("opens the responsive image selected by the browser in the keyboard viewer", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Responsive picture", 1);
    const selected = `${origin}delayed-image.svg`;
    const fallback = `${origin}og.png`;
    const html = cleanArticleHtml(
      `<picture><source media="(min-width: 1px)" srcset="${selected}"><img src="${fallback}" alt="Landscape"></picture>`,
    );
    database.connection
      .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ?")
      .run(html, sample.articles[0]?.title);
    const page = await open("magazine");
    try {
      const images: string[] = [];
      page.on("request", (request) => {
        if (request.resourceType() === "image") images.push(request.url());
      });
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.getByRole("button", { name: `Open ${sample.articles[0]?.title}` }).press("Enter");
      const enlarge = page.getByRole("button", { name: "Enlarge image: Landscape" });
      const image = enlarge.locator("img");
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.currentSrc))
        .toBe(selected);
      await enlarge.press("Space");
      const preview = page.getByRole("dialog", { name: "Image preview" });
      const displayed = await preview.locator("img").evaluate(async (img: HTMLImageElement) => {
        await img.decode();
        return img.currentSrc;
      });
      expect(displayed).toBe(selected);
      expect(images).not.toContain(fallback);
      await page.keyboard.press("Escape");
      await expect
        .poll(() => enlarge.evaluate((button) => button.matches(":focus-visible")))
        .toBe(true);
    } finally {
      await page.close();
    }
  });

  it("zooms the photo and skips tracking pixels when browsing images in one article", async () => {
    const { database, expect, open, origin } = getReader();
    const missing = `${origin}test-media/missing.png`;
    const { feed } = seedReaderBacklog(database, "Illustrations", [
      {
        feedContentHtml: `<img src="${origin}delayed-image.svg" alt="Diagram">
        <img src="${origin}delayed-image.svg?pixel" width="1" height="1" alt="">
        <a href="${origin}"><img src="${missing}" alt="Chart"></a>`,
      },
      {},
    ]);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${feed.id}/all`);
      await page.locator(".article-open-button").first().click();
      const article = page.url();
      await page.getByRole("button", { name: "Enlarge image: Diagram" }).press("Enter");
      const viewer = page.getByRole("dialog", { name: "Image preview" });
      const photo = viewer.getByRole("img", { name: "Diagram" });
      const width = () => photo.evaluate((img) => img.getBoundingClientRect().width);
      await photo.evaluate((img: HTMLImageElement) => img.decode());
      const fit = await width();
      await photo.hover();
      await page.mouse.wheel(0, -100);
      await expect.poll(width).toBeGreaterThan(fit);
      await page.keyboard.press("0");
      await expect.poll(width).toBe(fit);
      await page.keyboard.press("-");
      await expect.poll(width).toBeLessThan(fit);
      await page.keyboard.press("+");
      await expect.poll(width).toBe(fit);
      await page.keyboard.press("ArrowRight");
      await viewer.getByRole("alert").filter({ hasText: "Image unavailable" }).waitFor();
      const original = viewer.getByRole("link", { name: "Try the original image" });
      expect(await original.getAttribute("href")).toBe(missing);
      await page.keyboard.press("k");
      await photo.waitFor();
      await page.keyboard.press("j");
      await original.waitFor();
      await viewer.getByRole("button", { name: "Close image viewer" }).click();
      await viewer.waitFor({ state: "hidden" });
      expect(page.url()).toBe(article);
    } finally {
      await page.close();
    }
  });

  it("loads equations on demand without blocking navigation while the renderer downloads", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "On-demand equations", 2);
    const articles = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "all",
    }).articles;
    const [plain, formula] = articles;
    if (!plain || !formula) throw new Error("Equation fixture is incomplete");
    const update = database.connection.prepare(
      "UPDATE articles SET feed_content_html = ? WHERE id = ?",
    );
    update.run(
      String.raw`<p>Ordinary prose costs $5.</p><pre><code>\(code\) $$example$$</code></pre>`,
      plain.id,
    );
    update.run(String.raw`<p>An equation: \(E = mc^2\).</p>`, formula.id);
    const page = await open("magazine");
    const requests: string[] = [];
    let release = () => {};
    const download = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/katex|auto-render/, async (route) => {
      requests.push(route.request().url());
      await download;
      await route.continue();
    });
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.getByRole("button", { name: `Open ${plain.title}`, exact: true }).click();
      const content = page.locator(".article-swipe-layer.is-active .article-content");
      await content.locator("pre").waitFor();
      expect(requests).toHaveLength(0);
      expect(await content.textContent()).toContain("Ordinary prose costs $5.");
      await page.getByRole("button", { name: "Next article (J)", exact: true }).click();
      await expect.poll(() => requests.length).toBeGreaterThan(0);
      expect(await content.textContent()).toContain(String.raw`\(E = mc^2\)`);
      await page.getByRole("button", { name: "Previous article (K)", exact: true }).click();
      await content.locator("pre").waitFor();
      release();
      await page.getByRole("button", { name: "Next article (J)", exact: true }).click();
      await content.locator("math").waitFor();
      expect(await content.locator("annotation").textContent()).toBe("E = mc^2");
      await page.getByRole("button", { name: "Previous article (K)", exact: true }).click();
      await content.locator("pre").waitFor();
      expect(await content.locator("math").count()).toBe(0);
      expect(await content.locator("code").textContent()).toBe(String.raw`\(code\) $$example$$`);
    } finally {
      release();
      await page.close();
    }
  });

  it("keeps the prepared player while the article loads and stops it on return", async () => {
    const { expect, open } = getReader();
    const page = await open("magazine");
    const details = Promise.withResolvers<void>();
    try {
      await page.route("**/api/articles/2", async (route) => {
        if (route.request().method() === "GET") await details.promise;
        await route.continue();
      });
      await page.locator(".article-open-button").first().click();
      const player = page.locator(".article-media-player iframe");
      const frame = await (await player.elementHandle())?.contentFrame();
      if (!frame) throw new Error("Missing player frame");
      const video = frame.locator("video");
      await expect
        .poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState))
        .toBeGreaterThan(1);
      expect(await player.isVisible()).toBe(false);

      await page.keyboard.press("j");
      await player.waitFor({ state: "visible" });
      const loading = page.getByRole("status", { name: "Loading article" });
      await loading.waitFor();
      details.resolve();
      await loading.waitFor({ state: "hidden" });
      const source = page.locator(".article-swipe-layer.is-active .article-source-row");
      expect(await source.innerText()).toContain("Video");
      expect(await source.innerText()).not.toMatch(/\bviews?\b/i);
      expect(frame.isDetached()).toBe(false);
      expect(await video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThan(1);
      await page.keyboard.press("k");
      await expect.poll(() => frame.isDetached()).toBe(true);
    } finally {
      details.resolve();
      await page.close();
    }
  });

  it("switches the player and view count together and stops the video being left", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Video queue", 3);
    const update = database.connection.prepare(
      "UPDATE articles SET media_json = ?, feed_content_html = NULL WHERE title = ?",
    );
    for (const [index, article] of sample.articles.entries()) {
      update.run(
        JSON.stringify({
          type: "video",
          provider: "youtube",
          viewCount: [0, 1, 1_284_000][index],
          embedUrl: `${origin}player#${article.externalId}`,
          thumbnailUrl: `${origin}delayed-image.svg`,
        }),
        article.title,
      );
    }

    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.locator(".article-open-button").nth(1).click();
      const active = page.locator(".article-swipe-layer.is-active iframe");
      const prepared = page.locator(".article-preload iframe");
      await expect.poll(() => prepared.count()).toBe(2);
      for (const [key, index, views] of [
        ["k", 0, "0 views"],
        ["j", 1, "1 view"],
        ["j", 2, "1.3M views"],
        ["k", 1, "1 view"],
      ] as const) {
        const leaving = await (await active.elementHandle())?.contentFrame();
        if (!leaving) throw new Error("Missing active player");
        await leaving.locator("video").evaluate((video: HTMLVideoElement) => video.play());
        const target = page.locator(`iframe[src$="#article-${index}"]`);
        const ready = await (await target.elementHandle())?.contentFrame();
        if (!ready) throw new Error("Missing adjacent player");
        await expect
          .poll(() =>
            ready.locator("video").evaluate((video: HTMLVideoElement) => video.readyState),
          )
          .toBeGreaterThan(1);
        expect(await target.isVisible()).toBe(false);
        await page.keyboard.press(key);
        await target.waitFor({ state: "visible" });
        await page
          .locator(".article-swipe-layer.is-active")
          .getByText(views, { exact: true })
          .waitFor();
        expect(await (await active.elementHandle())?.contentFrame()).toBe(ready);
        await expect.poll(() => leaving.isDetached()).toBe(true);
      }
      await page.keyboard.press("Escape");
      await expect.poll(() => page.locator(".article-media-player iframe").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 20_000);

  it("stops a playing native video when moving to the next article", async () => {
    const { expect, open } = getReader();
    const page = await open("magazine");
    try {
      await page.locator(".article-open-button").first().click();
      const video = page.locator(".article-swipe-layer.is-active video").first();
      const handle = await video.elementHandle();
      if (!handle) throw new Error("Missing video");
      await handle.evaluate(async (element: HTMLVideoElement) => {
        element.muted = true;
        await element.play();
      });
      await expect
        .poll(() => handle.evaluate((element: HTMLVideoElement) => element.currentTime))
        .toBeGreaterThan(0);
      await page.getByRole("button", { name: "Next article (J)" }).click();
      await page.locator(".article-swipe-layer.is-active iframe").waitFor();
      await expect
        .poll(() => handle.evaluate((element: HTMLVideoElement) => element.paused))
        .toBe(true);
    } finally {
      await page.close();
    }
  });

  it("holds the visible paragraph steady when a delayed image above it loads", async () => {
    const { expect, holdResponse, open } = getReader();
    const url = seedArticle(
      "Delayed illustration",
      `<img src="/delayed-image.svg?illustration" alt="Landscape">${"<p>Continue reading.</p>".repeat(60)}`,
    );
    const page = await open("magazine");
    try {
      const photo = holdResponse("/delayed-image.svg?illustration");
      await page.goto(url);
      const paragraph = page.locator(".article-content p").nth(5);
      await paragraph.evaluate((element) => element.scrollIntoView({ block: "start" }));
      await settle(page);
      const before = await paragraph.evaluate((element) => element.getBoundingClientRect().top);
      expect(await photo.ready).toBe(200);
      photo.release();
      await expect
        .poll(() =>
          page
            .locator(".article-content img")
            .first()
            .evaluate((image: HTMLImageElement) => image.naturalHeight),
        )
        .toBe(600);
      await settle(page);
      const after = await paragraph.evaluate((element) => element.getBoundingClientRect().top);
      expect(Math.abs(after - before)).toBeLessThan(2);
    } finally {
      await page.close();
    }
  });

  it("shows post media and article text in their final form on the first frame", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Prepared media", 3, origin);
    const posts = [
      ["https://example.test/plain", "<p>Plain opening post.</p>"],
      [
        "https://x.com/reader/status/1900000000000000001",
        '<p>Post text.</p><a href="https://x.com/reader/status/1900000000000000001#m"><br>Video<br><img src="https://pbs.twimg.com/amplify_video_thumb/fixture.jpg"></a>',
      ],
      [
        "https://t.me/readerchannel/42",
        "<p>Обычный текст канала, <em>выделенный курсивом</em>.</p>",
      ],
    ];
    for (const [index, [url, html]] of posts.entries())
      database.connection
        .prepare("UPDATE articles SET url = ?, feed_content_html = ? WHERE title = ?")
        .run(url, html, sample.articles[index]?.title);
    const page = await open("magazine");
    const preparedMedia = new Set<string>();
    const mediaPath = /\/api\/articles\/\d+\/(x|telegram)-media/;
    page.on("requestfinished", (request) => {
      const kind = mediaPath.exec(request.url())?.[1];
      if (kind) preparedMedia.add(kind);
    });
    // Font files take as long as on a hosted server.
    await page.route(/\.woff2(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await route.continue();
    });
    const firstFrame = (index: number) =>
      page.evaluate(
        (title) =>
          new Promise<{ xVideo: boolean; telegramMedia: boolean; finalFont: boolean }>(
            (resolve) => {
              const check = () => {
                const layer = document.querySelector(".article-swipe-layer.is-active");
                if (!layer?.querySelector("h2")?.textContent?.startsWith(title)) {
                  requestAnimationFrame(check);
                  return;
                }
                resolve({
                  xVideo: Boolean(layer.querySelector(".x-video-player")),
                  telegramMedia: Boolean(layer.querySelector(".telegram-media-gallery")),
                  finalFont: ["normal", "italic"].every((style) =>
                    document.fonts.check(`${style} 1em "IBM Plex Sans Variable"`, "Ж"),
                  ),
                });
              };
              check();
            },
          ),
        sample.articles[index]?.title ?? "",
      );
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.evaluate(() => document.fonts.ready);
      await page
        .getByRole("button", { name: `Open ${sample.feed.title} 0000`, exact: true })
        .click();
      await expect.poll(() => [...preparedMedia].sort()).toEqual(["telegram", "x"]);
      // Media requested from here on never arrives, so only prepared media can show.
      await page.route(mediaPath, () => {});
      await page.keyboard.press("j");
      expect(await firstFrame(1)).toMatchObject({ xVideo: true });
      await page.keyboard.press("j");
      expect(await firstFrame(2)).toEqual({ xVideo: false, telegramMedia: true, finalFont: true });
    } finally {
      await page.close();
    }
  }, 20_000);
});
