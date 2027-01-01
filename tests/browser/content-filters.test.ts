import { describe, it } from "vitest";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { getReader } from "./reader-browser-fixture.js";

describe("reader content filters", () => {
  it("previews and hides a repeated section from a selection across consecutive articles", async () => {
    const { database, expect, open, origin } = getReader();
    const { feed } = seedReaderBacklog(database, "Regional news", 2);
    const appeal =
      '<div><h3>Support our work</h3><div><img src="/delayed-image.svg" width="100" height="75" alt="Donate"><div>Readers fund our editorial team.</div></div></div>';
    const fullAppeal = appeal.replace(
      "<div>Readers fund our editorial team.</div>",
      "<p>Readers fund our <b>editorial team</b>.</p>",
    );
    const rows = database.connection
      .prepare(`UPDATE articles SET feed_content_html = ?, content_html = ?,
      extraction_status = 'complete', content_source = 'article' WHERE source_id = ? RETURNING id`)
      .all(
        `${appeal}<p>First line of the report.</p>`,
        `${fullAppeal}<p>Full report.</p>`,
        database.sources.sourceIdForFeed(feed.id),
      ) as { id: number }[];
    const page = await open("magazine");
    try {
      await page.goto(`${origin}articles/${rows[0]?.id}`);
      const paragraph = page.getByText("Readers fund our");
      await paragraph.dblclick({ position: { x: 12, y: 10 } });
      await page.getByRole("button", { name: "Hide from article" }).click();
      const dialog = page.getByRole("dialog", { name: "Hide from article" });
      expect(await dialog.getByLabel("Contains").inputValue()).toBe("Readers");
      await dialog.getByText("2 paragraphs in 2 articles").waitFor();
      await dialog.getByRole("button", { name: "Preview result" }).click();
      await dialog.getByText("Support our work").waitFor();
      expect(await dialog.getByRole("presentation").count()).toBe(1);
      await dialog.getByLabel("Contains").fill("our editorial team");
      await dialog.getByLabel("Hide surrounding section").check();
      await dialog.getByText("2 sections in 2 articles").waitFor();
      const previewImage = dialog.getByRole("presentation");
      expect(await previewImage.count()).toBe(1);
      await dialog.getByRole("button", { name: "Preview result" }).click();
      expect(await previewImage.count()).toBe(0);
      await dialog.getByText("First line of the report.").waitFor();
      await dialog.getByRole("button", { name: "Save and return" }).click();
      await dialog.waitFor({ state: "hidden" });
      const original = page.getByRole("button", { name: "Show original" });
      await original.waitFor();
      expect(await paragraph.count()).toBe(0);
      expect(await page.getByText("Support our work").count()).toBe(0);
      expect(await page.locator(".article-content img").count()).toBe(0);
      await page.getByText("First line of the report.").waitFor();
      await original.click();
      await paragraph.waitFor();
      await page.getByRole("button", { name: "Apply filters" }).click();
      await page.getByRole("button", { name: /Show full article/ }).click();
      await page.getByText("Full report.").waitFor();
      expect(await paragraph.count()).toBe(0);
      await page.goto(`${origin}feeds/${feed.id}/all`);
      await page.locator(".article-open-button").first().click();
      await original.click();
      await paragraph.waitFor();
      await page.keyboard.press("j");
      await original.waitFor();
      expect(await paragraph.count()).toBe(0);
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("switch", { name: /Enable Filter: our editorial team/ }).click();
      await expect
        .poll(() => database.rules.listRules(1).find((r) => r.feedId === feed.id)?.enabled)
        .toBe(false);
      await page.goto(`${origin}feeds/${feed.id}/all`);
      await page.locator(".article-open-button").first().click();
      await paragraph.waitFor();
      await page.keyboard.press("j");
      await page.locator(".article-header h2", { hasText: "0001" }).waitFor();
      await paragraph.waitFor();
    } finally {
      await page.close();
    }
  }, 20000);

  it("reveals consecutive matches in place without exposing a separate match", async () => {
    const { database, expect, open, origin } = getReader();
    const { feed, sourceId } = seedReaderBacklog(database, "Local dispatch", 1);
    const { id } = database.connection
      .prepare("UPDATE articles SET feed_content_html = ? WHERE source_id = ? RETURNING id")
      .get(
        "<p>Lead.</p><p>Promo one.</p>\n<p>Promo two.</p><p>Story.</p><p>Promo three.</p><p>End.</p>",
        sourceId,
      ) as { id: number };
    database.rules.createRule(1, {
      name: "Promotions",
      feedId: feed.id,
      action: "hide_content",
      conditionOperator: "or",
      conditions: [{ field: "paragraph", pattern: "promo", target: "paragraph", wholeWords: true }],
    });
    const page = await open("magazine");
    try {
      await page.goto(`${origin}articles/${id}`);
      const body = page.locator(".article-content-layer.is-original .article-content");
      const reveal = body.getByRole("button", { name: "Show original" });
      await reveal.last().waitFor();
      const text = async () => (await body.innerText()).replace(/\s+/g, " ");
      expect(await text()).toMatch(
        /Lead\. 2 paragraphs hidden .* Story\. 1 paragraph hidden .* End\./,
      );
      await reveal.first().click();
      expect(await text()).toMatch(/Lead\. .*Promo one\. Promo two\. Story\. 1 paragraph hidden/);
      expect(await text()).not.toContain("Promo three");
      await reveal.click();
      await body.getByRole("button", { name: "Apply filters" }).first().click();
      expect(await text()).toMatch(/Lead\. 2 paragraphs hidden .* Story\. .*Promo three\. End\./);
    } finally {
      await page.close();
    }
  });

  it("opens the selected passage, previews nearby folds on a phone and saves a searchable rule", async () => {
    const { database, expect, open, origin } = getReader();
    const { feed, sourceId } = seedReaderBacklog(database, "Evening paper", 1);
    const { id } = database.connection
      .prepare("UPDATE articles SET feed_content_html = ? WHERE source_id = ? RETURNING id")
      .get(
        "<p>Appeal one.</p><p>Appeal two.</p><p>Story.</p><p>Appeal three.</p><p>End.</p>",
        sourceId,
      ) as { id: number };
    const page = await open("magazine");
    try {
      await page.goto(`${origin}articles/${id}`);
      await page.getByText("Appeal three.").dblclick({ position: { x: 12, y: 10 } });
      await page.getByRole("button", { name: "Hide from article" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("3 paragraphs in 1 article").waitFor();
      await dialog.getByText("2 of 2").waitFor();
      expect(await dialog.innerText()).toContain("Appeal three.");
      await page.setViewportSize({ width: 320, height: 680 });
      await dialog.getByRole("button", { name: "Preview 3 paragraphs · 1 article" }).click();
      await dialog.getByRole("button", { name: "Preview result" }).click();
      await dialog.getByText("1 paragraph hidden").waitFor();
      expect(await dialog.innerText()).not.toContain("Appeal three.");
      await dialog.getByRole("button", { name: "Previous match in this article" }).click();
      await dialog.getByRole("button", { name: /2 paragraphs hidden.*Show original/ }).click();
      expect(await dialog.innerText()).toContain("Appeal two.");
      expect(await dialog.innerText()).not.toContain("Appeal three.");
      await dialog.getByRole("button", { name: "Back to rule" }).click();
      await dialog.getByLabel("Rule name").fill("Donation prompts");
      await dialog.getByLabel("Rule name").press("Control+Enter");
      await dialog.waitFor({ state: "hidden" });
      await page.getByText("2 paragraphs hidden").waitFor();
      await page.getByText("1 paragraph hidden").waitFor();
      await page.goto(`${origin}rules`);
      const search = page.getByRole("searchbox", { name: "Search rules" });
      await search.fill("appeal evening section");
      await page.getByText("No matching rules").waitFor();
      await search.fill("appeal evening paragraph");
      await page.getByRole("button", { name: "Edit Donation prompts" }).click();
      expect(await dialog.getByLabel("Contains").inputValue()).toBe("Appeal");
      expect(database.rules.listRules(1).find((rule) => rule.feedId === feed.id)?.name).toBe(
        "Donation prompts",
      );
    } finally {
      await page.close();
    }
  }, 20000);

  it("uses a single keyword for current and future articles and lets the reader restore an empty body", async () => {
    const { database, expect, open, origin } = getReader();
    const sample = seedReaderBacklog(database, "Market bulletin", 1);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Add rule", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Hide from article" }).click();
      const contains = dialog.getByLabel("Contains");
      await contains.fill("cardano");
      await dialog.getByText("No matching articles.").waitFor();
      await dialog.getByRole("button", { name: "Save rule" }).click();
      await dialog.waitFor({ state: "hidden" });
      const next = sample.articles.map((article) => ({
        ...article,
        externalId: "new-post",
        title: "New bulletin",
        url: `${article.url}/new`,
        feedContentHtml: "<p>First Cardano update</p><p>Another CARDANO update</p>",
      }));
      database.feeds.updateFeed(1, sample.feed.id, { paused: false });
      database.ingestion.completeRefresh(sample.sourceId, {
        ...sample.refresh,
        parsed: { title: sample.feed.title, siteUrl: null, articles: next },
      });
      database.feeds.updateFeed(1, sample.feed.id, { paused: true });
      const id = database.connection
        .prepare("SELECT id FROM articles WHERE source_id = ? AND external_id = 'new-post'")
        .pluck()
        .get(sample.sourceId);
      const rules = Promise.withResolvers<void>();
      await page.route(
        "**/api/rules",
        async (route) => {
          await rules.promise;
          await route.continue();
        },
        { times: 1 },
      );
      try {
        await page.goto(`${origin}articles/${id}`);
        await page.getByRole("heading", { name: /New bulletin/ }).waitFor();
        expect(await page.getByText(/Cardano update/i).count()).toBe(0);
      } finally {
        rules.resolve();
      }
      await page.getByText("2 paragraphs hidden").waitFor();
      expect(await page.getByText(/Cardano update/i).count()).toBe(0);
      await page.getByRole("button", { name: "Show original" }).click();
      expect(await page.getByText(/Cardano update/i).count()).toBe(2);
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Edit Filter: cardano" }).click();
      await dialog.getByText("2 paragraphs in 1 article").waitFor();
      await contains.fill("first cardano");
      await dialog.getByText("1 paragraph in 1 article").waitFor();
      await dialog.getByRole("button", { name: "Save rule" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.goto(`${origin}articles/${id}`);
      await page.getByText("1 paragraph hidden").waitFor();
      expect(await page.getByText(/Cardano update/i).allTextContents()).toEqual([
        "Another CARDANO update",
      ]);
    } finally {
      await page.close();
    }
  }, 20000);
});
