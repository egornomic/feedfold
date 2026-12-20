import { describe, expect, it } from "vitest";
import { cleanArticleHtml } from "../../src/server/article-html.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import {
  database,
  delayedImage,
  desktopAppPath,
  open,
  origin,
  settle,
  surface,
} from "./reader-browser-fixture.js";

function seedFootnoteArticle(title: string, html: string, url = origin) {
  const sample = seedReaderBacklog(database, title, 1);
  const { id } = database.connection
    .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ? RETURNING id")
    .get(cleanArticleHtml(html, url), sample.articles[0]?.title) as { id: number };
  return `${origin}articles/${id}`;
}

describe(`${desktopAppPath ? "desktop" : "browser"} virtual reading with a populated database`, () => {
  it("previews a footnote and follows both links inside the open article", async () => {
    const url = seedFootnoteArticle(
      "Notes",
      `<p>Before<br>First claim<sup><a href="#fn:1">1</a></sup>.<br>After</p>
      ${"<p>More text.</p>".repeat(50)}
      <ol><li><p>A <em>useful</em> detail.<img src="/delayed-image.svg" alt=""> <a href="#fnref:1">↩</a></p></li></ol>`,
    );
    const page = await open("magazine");
    try {
      await page.goto(url);
      const reference = page.getByRole("link", { name: "1", exact: true });
      const preview = page.getByRole("dialog", { name: "Footnote 1" });
      await reference.hover();
      await preview.waitFor();
      expect((await preview.innerText()).trim()).toBe("A useful detail.");
      await expect
        .poll(() =>
          preview.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth),
        )
        .toBeGreaterThan(0);
      await page.mouse.move(0, 0);
      await preview.waitFor({ state: "hidden" });
      await reference.click();
      const back = page.getByRole("link", { name: "Return to reference 1" });
      await expect
        .poll(() =>
          back.evaluate((a) => {
            const rect = a.getBoundingClientRect();
            return (
              a.closest("li") === document.activeElement &&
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
    const url = seedFootnoteArticle(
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
      if (!desktopAppPath) {
        const [source] = await Promise.all([page.waitForEvent("popup"), link.click()]);
        expect(source.url()).toBe(`${origin}player`);
        await source.close();
      }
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
    const url = seedFootnoteArticle(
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
    const url = seedFootnoteArticle(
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
    const url = seedFootnoteArticle(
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
      const spacing = await paragraph.evaluate((p) => {
        const height = p.getBoundingClientRect().height;
        const lineHeight = parseFloat(getComputedStyle(p).lineHeight);
        return height - Math.round(height / lineHeight) * lineHeight;
      });
      expect(spacing).toBeCloseTo(0, 0);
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

  for (const [mode, context, start, end] of [
    ["magazine", "plain text", "", ""],
    ["expanded", "plain text", "", ""],
    ["magazine", "nested list", "<ul><li>Intro<ul><li>", "</li></ul></li></ul>"],
    ["magazine", "table", "<table><tr><td>", "</td></tr></table>"],
  ] as const) {
    it(`${mode}: resumes an opened article at the same paragraph in ${context} after a reload and resize`, async () => {
      const sample = seedReaderBacklog(database, `Long essay ${mode} ${context}`, 1);
      const paragraphs = Array.from(
        { length: 60 },
        (_, i) => `<p>Section ${i}. ${"An essay with many lines of text. ".repeat(9)}</p>`,
      ).join("");
      const { id } = database.connection
        .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ? RETURNING id")
        .get(start + paragraphs + end, sample.articles[0]?.title) as { id: number };
      const page = await open(mode);
      try {
        await page.goto(`${origin}articles/${id}`);
        const pane =
          mode === "magazine" ? page.locator(".article-swipe-layer.is-active") : surface(page);
        const paragraph = pane.locator(".article-content p").nth(28);
        const offset = () =>
          paragraph.evaluate((p) => {
            const reader = p.closest(".article-swipe-layer, .expanded-stream");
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
    const sample = seedReaderBacklog(database, "Photo essay", 1);
    const html = `${"<p>Introduction</p>".repeat(24)}<figure><img src="${origin}delayed-image.svg" alt="Landscape"></figure>`;
    database.connection
      .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ?")
      .run(html, sample.articles[0]?.title);
    const page = await open("expanded");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      const image = page.getByRole("img", { name: "Landscape" });
      await image.scrollIntoViewIfNeeded();
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(800);
      const position = () => surface(page).evaluate((element) => element.scrollTop);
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

  it("loads equations on demand without blocking navigation while the renderer downloads", async () => {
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

  for (const [update, offscreen] of [
    ["full text", false],
    ["AI summary", false],
    ["full text", true],
  ] as const) {
    const navigation = offscreen ? " (offscreen keyboard target)" : "";
    it(`keeps the next article heading steady after loading ${update} above it${navigation}`, async () => {
      const id = 4;
      database.connection
        .prepare(
          "UPDATE articles SET content_html = ?, extraction_status = 'complete' WHERE id = ?",
        )
        .run("<p>Expanded article text.</p>".repeat(30), id);
      const revision = (
        database.connection
          .prepare("SELECT content_revision AS revision FROM articles WHERE id = ?")
          .get(id) as { revision: number }
      ).revision;
      database.ai.saveArticleAiSummary(1, id, revision, {
        promptVersion: 1,
        promptId: null,
        sourceKind: "feed",
        provider: "openai",
        model: "saved-summary",
        text: `## Cached summary\n\n${"A saved summary paragraph.\n\n".repeat(20)}`,
        usage: { inputTokens: 20, outputTokens: 20 },
      });
      const page = await open("expanded");
      try {
        for (let activeId = 1; activeId <= id; activeId++) {
          if (offscreen && activeId === id) {
            await surface(page).evaluate((element) => {
              element.scrollTop = 0;
            });
            await page.locator(`[data-article-id="${id}"]`).waitFor({ state: "detached" });
          }
          await page.keyboard.press("j");
          await expect
            .poll(() =>
              page
                .locator(".expanded-article.is-active")
                .locator("..")
                .getAttribute("data-article-id"),
            )
            .toBe(String(activeId));
        }
        const next = page.locator(`[data-article-id="${id + 1}"] h2`);
        await next.evaluate(async (element) => {
          element.scrollIntoView({ block: "start" });
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        });
        const headingTop = () => next.evaluate((element) => element.getBoundingClientRect().top);
        const before = await headingTop();
        const displacement = async () => Math.abs((await headingTop()) - before);
        await page.keyboard.press(update === "full text" ? "w" : "m");
        const changedArticle = page.locator(`[data-article-id="${id}"]`);
        await expect
          .poll(
            () =>
              changedArticle
                .getByText(
                  update === "full text" ? "Expanded article text." : "A saved summary paragraph.",
                  { exact: true },
                )
                .count(),
            { timeout: 5000 },
          )
          .toBe(update === "full text" ? 30 : 20);
        // Content rendering and the observer's scroll correction finish in separate frames.
        await expect.poll(displacement).toBeLessThan(2);
        // A later list measurement must not undo the scroll correction.
        await settle(page);
        expect(await displacement()).toBeLessThan(2);
      } finally {
        await page.close();
      }
    });
  }

  it("keeps the prepared player while the article loads and stops it on return", async () => {
    const page = await open("magazine");
    const details = Promise.withResolvers<void>();
    try {
      await page.route("**/api/articles/2", async (route) => {
        if (route.request().method() === "GET") await details.promise;
        await route.continue();
      });
      // Start in magazine view without article text cached from expanded view.
      await page.reload();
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
      expect(frame.isDetached()).toBe(false);
      expect(await video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThan(1);
      await page.keyboard.press("k");
      await expect.poll(() => frame.isDetached()).toBe(true);
    } finally {
      details.resolve();
      await page.close();
    }
  });

  it("uses either prepared player and stops the one being left", async () => {
    const sample = seedReaderBacklog(database, "Video queue", 3);
    const update = database.connection.prepare(
      "UPDATE articles SET media_json = ?, feed_content_html = NULL WHERE title = ?",
    );
    for (const article of sample.articles) {
      update.run(
        JSON.stringify({
          type: "video",
          provider: "youtube",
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
      for (const [key, index] of [
        ["k", 0],
        ["j", 1],
        ["j", 2],
        ["k", 1],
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
        expect(await (await active.elementHandle())?.contentFrame()).toBe(ready);
        await expect.poll(() => leaving.isDetached()).toBe(true);
      }
      await page.keyboard.press("Escape");
      await expect.poll(() => page.locator(".article-media-player iframe").count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 20_000);

  it("keeps native and embedded players alive while scrolling away and back", async () => {
    const page = await open("expanded");
    try {
      const video = page.locator(".article-content video").first();
      const handle = await video.elementHandle();
      await video.evaluate(async (element: HTMLVideoElement) => {
        element.muted = true;
        await element.play();
      });
      await expect
        .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
        .toBeGreaterThan(0);
      const start = await video.evaluate((element: HTMLVideoElement) => element.currentTime);
      await page.locator(".article-media-player iframe").click();
      const frameElement = await page.locator(".article-media-player iframe").elementHandle();
      const frame = await frameElement?.contentFrame();
      if (!frame) throw new Error("Missing embedded player");
      await frame.locator("video").evaluate(async (element: HTMLVideoElement) => {
        element.muted = true;
        await element.play();
      });
      await expect
        .poll(() =>
          frame.locator("video").evaluate((element: HTMLVideoElement) => element.currentTime),
        )
        .toBeGreaterThan(0);
      await surface(page).evaluate((element) => {
        element.scrollTop = 14000;
      });
      await settle(page);
      expect(
        await handle?.evaluate((element: HTMLVideoElement) => ({
          connected: element.isConnected,
          paused: element.paused,
          playing: element.currentTime > 0,
        })),
      ).toEqual({ connected: true, paused: false, playing: true });
      expect(await frameElement?.evaluate((element) => element.isConnected)).toBe(true);
      const timeAway = await frame
        .locator("video")
        .evaluate((element: HTMLVideoElement) => element.currentTime);
      await surface(page).evaluate((element) => {
        element.scrollTop = 0;
      });
      await settle(page);
      expect(
        await video.evaluate((element: HTMLVideoElement) => element.currentTime),
      ).toBeGreaterThan(start);
      expect(
        await frame.locator("video").evaluate((element: HTMLVideoElement) => element.currentTime),
      ).toBeGreaterThan(timeAway);
      expect(await page.locator(".virtual-article-row").count()).toBeLessThan(25);
    } finally {
      await page.close();
    }
  });

  it("holds the visible paragraph steady when a delayed image above it loads", async () => {
    delayedImage.held = true;
    const page = await open("expanded");
    try {
      const paragraph = page.locator(".article-content p").first();
      await paragraph.evaluate((element) => element.scrollIntoView({ block: "start" }));
      await settle(page);
      const before = await paragraph.evaluate((element) => element.getBoundingClientRect().top);
      delayedImage.release();
      delayedImage.held = false;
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
      delayedImage.release();
      delayedImage.held = false;
      await page.close();
    }
  });

  it("keeps a text selection attached while its article leaves and reenters the rendered range", async () => {
    const page = await open("expanded");
    try {
      const text = await page
        .locator(".article-content p")
        .first()
        .evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
          return window.getSelection()?.toString();
        });
      await settle(page);
      await surface(page).evaluate((element) => {
        element.scrollTop = 9000;
      });
      await settle(page);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(text);
      expect(await page.locator(".virtual-article-row").count()).toBeLessThan(25);
      await surface(page).evaluate((element) => {
        element.scrollTop = 0;
      });
      await settle(page);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(text);
    } finally {
      await page.close();
    }
  });

  it("shows post media and article text in their final form on the first frame", async () => {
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
    let mediaAvailable = true;
    await page.route(mediaPath, async (route) => {
      const kind = route.request().url().includes("/x-media/") ? "x" : "telegram";
      if (!mediaAvailable) return;
      await route.fulfill({
        json:
          kind === "x"
            ? {
                sourceUrl: `${origin}test-media/article-video.mp4`,
                posterUrl: null,
                aspectRatio: 1.5,
              }
            : {
                items: [
                  {
                    kind: "image",
                    sourceUrl: `${origin}delayed-image.svg`,
                    posterUrl: null,
                    aspectRatio: 1.5,
                  },
                ],
              },
      });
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
      mediaAvailable = false;
      await page.keyboard.press("j");
      expect(await firstFrame(1)).toMatchObject({ xVideo: true });
      await page.keyboard.press("j");
      expect(await firstFrame(2)).toEqual({ xVideo: false, telegramMedia: true, finalFont: true });
    } finally {
      await page.close();
    }
  }, 20_000);
});
