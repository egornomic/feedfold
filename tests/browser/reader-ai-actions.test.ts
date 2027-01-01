import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { AppDatabase } from "../../src/server/database.js";
import { createAiProviders } from "../../src/server/features/ai/providers.js";
import { replacePrompts, saveSummary } from "../helpers/prompts.js";
import { backlogArticles } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

let reader: Awaited<ReturnType<typeof startHostedReader>>;
let database: AppDatabase;
let provider: Server;
let context: BrowserContext;
let feedId: number;
let pendingSummary: Promise<void> | undefined;

beforeAll(async () => {
  provider = createHttpServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", async () => {
      const { instructions, input } = JSON.parse(body) as { instructions: string; input: string };
      const task = instructions.split("Task:\n")[1]?.split("\n")[0] ?? "";
      const name = task.startsWith("Fact-check")
        ? "Fact-check"
        : task.startsWith("Summarize")
          ? "Summary"
          : task;
      if (name === "Summary") await pendingSummary;
      const full = input.includes("Corrected article text");
      let text = full ? "Corrected result" : `${name} result`;
      if (input.startsWith("Target language:")) {
        const french = full ? "Texte complet" : "Actualités";
        text = JSON.stringify({ 0: input.includes("Polish") ? "Wiadomości" : french });
      }
      const content =
        name === "Fact-check"
          ? [
              {
                type: "output_text",
                text: `\n${text}`,
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://news.example.test/report",
                    title: "Original report",
                    start_index: 1,
                    end_index: 1 + text.length,
                  },
                ],
              },
            ]
          : [{ type: "output_text", text }];
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          status: "completed",
          output: [{ type: "message", role: "assistant", content }],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  reader = await startHostedReader({ aiProviders: createAiProviders({ openai: providerUrl }) });
  database = reader.database;
  context = await reader.readerContext("ai-reader");
  const feedUrl = "https://example.test/ai.xml";
  await database.feeds.previewSubscription(1, feedUrl, async () => ({
    httpStatus: 200,
    etag: null,
    title: "AI actions",
    siteUrl: null,
    articles: backlogArticles(
      "AI actions",
      Array.from({ length: 10 }, () => ({ feedContentHtml: "<p>Daily news.</p>" })),
    ),
  }));
  feedId = database.feeds.createFeed(1, { feedUrl }).id;
  database.settings.updateSettings(1, {
    singleKeyShortcuts: true,
    customPromptChanges: replacePrompts(database, 1, [
      { id: "11111111-1111-4111-8111-111111111111", name: "Fact-check", prompt: "Fact-check it." },
      { id: "22222222-2222-4222-8222-222222222222", name: "Key ideas", prompt: "Key ideas." },
    ]),
  });
  const feature = await context.request.patch("/api/ai/features/article_summary", {
    data: { provider: "openai", model: "test-model" },
  });
  expect(feature.status()).toBe(200);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto("/settings/ai");
  await page.locator("#ai-api-key").fill("test-key");
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await page.getByText("API key saved", { exact: false }).waitFor();
  await page.close();
}, 60_000);

afterAll(async () => {
  await reader?.close();
  await new Promise((resolve) => provider.close(resolve));
}, 30_000);

async function openArticle(index: number): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`/feeds/${feedId}/all`);
  await page.getByRole("button", { name: "Magazine view", exact: true }).click();
  const title = `AI actions ${String(index).padStart(4, "0")}`;
  await page.getByRole("button", { name: `Open ${title}`, exact: true }).click();
  await page.locator(".article-swipe-layer.is-active h2", { hasText: title }).waitFor();
  return page;
}

async function runAction(page: Page, name: string) {
  await page.getByRole("button", { name: "Choose an AI action", exact: true }).first().click();
  await page.getByRole("menuitem", { name }).click();
}

function panel(page: Page) {
  return page.locator(".article-swipe-layer.is-active .article-ai-summary");
}

async function shownResult(page: Page) {
  return {
    heading: await panel(page).locator("h3").textContent(),
    text: await panel(page).locator(".article-summary-text").textContent(),
  };
}

async function reloadArticle(page: Page, id: number) {
  const reloaded = page.waitForResponse((response) =>
    response.url().endsWith(`/api/articles/${id}`),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await reloaded;
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

it("switches to another action while the first one is still running", async () => {
  const delay = Promise.withResolvers<void>();
  pendingSummary = delay.promise;
  const page = await openArticle(3);
  try {
    await runAction(page, "Summarize");
    await panel(page).getByText("Generating summary").waitFor();
    await runAction(page, "Fact-check");
    await panel(page).getByText("Fact-check result").waitFor();
    // The slower summary finishes after the fact-check and must not take its place.
    const summary = page.waitForResponse("/api/articles/4/summary");
    delay.resolve();
    await (await summary).finished();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await shownResult(page)).toEqual({
      heading: "Fact-check",
      text: expect.stringContaining("Fact-check result"),
    });
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    expect(await panel(page).locator("h3").textContent()).toBe("Summary");
  } finally {
    delay.resolve();
    pendingSummary = undefined;
    await page.close();
  }
}, 30_000);

it("keeps the updated summary after switching actions and reloading the article", async () => {
  const id = 5;
  saveSummary(database, 1, id);
  const page = await openArticle(id - 1);
  try {
    await runAction(page, "Summarize");
    await panel(page).getByText("Saved summary").waitFor();
    await panel(page).getByRole("button", { name: "Update summary", exact: true }).click();
    await panel(page).getByText("Summary result").waitFor();
    await runAction(page, "Fact-check");
    await panel(page).getByText("Fact-check result").waitFor();
    await reloadArticle(page, id);
    expect(await shownResult(page)).toEqual({
      heading: "Fact-check",
      text: expect.stringContaining("Fact-check result"),
    });
    const citations = panel(page).getByRole("link");
    expect(await citations.count()).toBe(1);
    expect(await citations.first().getAttribute("href")).toBe("https://news.example.test/report");
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    await reloadArticle(page, id);
    expect(await shownResult(page)).toEqual({ heading: "Summary", text: "Summary result" });
  } finally {
    await page.close();
  }
}, 30_000);

it("uses the current prompt after an edit in another tab without losing other results", async () => {
  const page = await openArticle(5);
  const previous = database.settings.getSettings(1).summaryPrompt;
  try {
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    await runAction(page, "Key ideas");
    await panel(page).getByText("Key ideas. result").waitFor();
    const refreshed = page.waitForResponse("**/api/bootstrap");
    const changed = await context.request.patch("/api/settings", {
      data: { summaryPrompt: "List dates" },
    });
    expect(changed.ok()).toBe(true);
    await (await refreshed).finished();
    await reloadArticle(page, 6);
    expect((await shownResult(page)).text).toBe("Key ideas. result");
    await runAction(page, "Summarize");
    await panel(page).getByText("List dates result").waitFor();
    expect(database.articles.getArticle(1, 6)?.aiSummary?.text).toBe("List dates result");
  } finally {
    await page.close();
    database.settings.updateSettings(1, { summaryPrompt: previous });
  }
}, 30_000);

function loadFullArticle(id: number) {
  database.extractions.requestExtraction(1, id);
  const job = database.extractions.claimExtraction(id);
  if (!job) throw new Error("Missing extraction request");
  database.extractions.completeExtraction(job, {
    contentHtml: "<p>Corrected article text.</p>",
    contentSource: "article",
    status: "complete",
    error: null,
    imageUrl: null,
  });
}

it.each(["language", "content"])(
  "ignores the old translation while translating a change in %s",
  async (change) => {
    const id = change === "language" ? 2 : 3;
    const previous = database.settings.getSettings(1).translationLanguage;
    database.settings.updateSettings(1, { translationLanguage: "French" });
    if (change === "content") loadFullArticle(id);
    const page = await openArticle(id - 1);
    const endpoint = `/api/articles/${id}/translation`;
    const first = reader.holdResponse(endpoint);
    try {
      await page.keyboard.press("t");
      expect(await first.ready).toBe(200);
      if (change === "language") {
        await context.request.patch("/api/settings", { data: { translationLanguage: "Polish" } });
        await page
          .getByRole("button", { name: /Translate to Polish/ })
          .first()
          .waitFor();
      } else {
        await page.keyboard.press("w");
        await page.getByText("Corrected article text.", { exact: true }).waitFor();
      }

      const second = reader.holdResponse(endpoint);
      await page.keyboard.press("t");
      expect(await second.ready).toBe(200);
      const old = page.waitForResponse(endpoint);
      first.release();
      await (await old).finished();
      await page.evaluate(() => new Promise(requestAnimationFrame));
      expect(await page.getByText("Actualités", { exact: true }).isVisible()).toBe(false);

      second.release();
      const translated = page.locator(".article-translation");
      await translated.waitFor();
      expect(await translated.innerText()).toBe(
        change === "language" ? "Wiadomości" : "Texte complet",
      );
    } finally {
      await page.close();
      database.settings.updateSettings(1, { translationLanguage: previous });
    }
  },
  30_000,
);

it("keeps the result for the full article when the feed summary arrives last", async () => {
  const id = 7;
  const page = await openArticle(id - 1);
  const endpoint = `/api/articles/${id}/summary`;
  const pending = reader.holdResponse(endpoint);
  try {
    await runAction(page, "Summarize");
    expect(await pending.ready).toBe(200);
    expect(database.articles.getArticle(1, id)?.aiSummary?.sourceKind).toBe("feed");
    loadFullArticle(id);
    await reloadArticle(page, id);
    await panel(page).getByText("This summary is out of date").waitFor();
    await runAction(page, "Summarize");
    await panel(page).getByText("Corrected result").waitFor();
    const old = page.waitForResponse(endpoint);
    pending.release();
    await (await old).finished();
    await runAction(page, "Summarize");
    expect((await shownResult(page)).text).toBe("Corrected result");
    expect(database.articles.getArticle(1, id)?.aiSummary?.sourceKind).toBe("full");
  } finally {
    await page.close();
  }
}, 30_000);

async function editSummaryPrompt(page: Page) {
  await page.keyboard.press("g");
  await page.keyboard.press(",");
  await page.getByRole("tab", { name: "AI", exact: true }).click();
  await page.getByRole("button", { name: "Edit defaults" }).click();
  await page.locator("#ai-summary-prompt").fill("Revised");
  await page.getByRole("button", { name: "Save prompts" }).click();
  await page.getByText("Default AI prompts saved").waitFor();
}

async function returnToArticle(page: Page) {
  await page.goBack();
  if (!new URL(page.url()).pathname.includes("/articles/")) await page.goBack();
  await page.locator(".article-swipe-layer.is-active h2").waitFor();
}

it("keeps the new prompt when a delayed save returns the old summary", async () => {
  const id = 8;
  const previous = database.settings.getSettings(1).summaryPrompt;
  saveSummary(database, 1, id);
  const page = await openArticle(id - 1);
  const endpoint = `/api/articles/${id}/state`;
  const pending = reader.holdResponse(endpoint);
  try {
    await page.keyboard.press("s");
    expect(await pending.ready).toBe(200);
    await editSummaryPrompt(page);
    const saved = page.waitForResponse(endpoint);
    pending.release();
    await (await saved).finished();
    await returnToArticle(page);
    await page
      .getByRole("button", { name: "Remove from Saved (S)", exact: true })
      .first()
      .waitFor();
    await runAction(page, "Summarize");
    await panel(page).locator(".article-summary-text p").waitFor();
    expect((await shownResult(page)).text).toBe("Revised result");
  } finally {
    await page.close();
    database.settings.updateSettings(1, { summaryPrompt: previous });
  }
}, 30_000);

it.each(["finished", "pending"])(
  "uses the new prompt for the next story when its download was %s at the time of the edit",
  async (download) => {
    const id = download === "finished" ? 9 : 10;
    const previous = database.settings.getSettings(1).summaryPrompt;
    saveSummary(database, 1, id);
    const endpoint = `/api/articles/${id}`;
    const pending = download === "pending" ? reader.holdResponse(endpoint) : null;
    const ready =
      pending?.ready ??
      context.waitForEvent("requestfinished", (request) => request.url().endsWith(endpoint));
    const page = await openArticle(id - 2);
    try {
      await ready;
      await editSummaryPrompt(page);
      pending?.release();
      await returnToArticle(page);
      await page.keyboard.press("j");
      await page.waitForURL(`**/articles/${id}`);
      await runAction(page, "Summarize");
      await panel(page).getByText("Revised result").waitFor();
      expect(database.articles.getArticle(1, id)?.aiSummary?.text).toBe("Revised result");
    } finally {
      await page.close();
      database.settings.updateSettings(1, { summaryPrompt: previous });
    }
  },
  30_000,
);

it.each(["pending", "finished"])(
  "keeps a direct article's %s translation when the surrounding list arrives",
  async (progress) => {
    const page = await context.newPage();
    const previous = database.settings.getSettings(1).translationLanguage;
    database.settings.updateSettings(1, { translationLanguage: "French" });
    const marked = await context.request.patch("/api/articles/1/state", { data: { isRead: true } });
    expect(marked.ok()).toBe(true);
    const held = reader.holdResponse(/^\/api\/articles\?/);
    try {
      await page.goto("/articles/1");
      await page.getByRole("heading", { name: /^AI actions 0000/ }).waitFor();
      expect(await held.ready).toBe(200);
      const translation =
        progress === "pending" ? reader.holdResponse("/api/articles/1/translation") : null;
      await page.keyboard.press("t");
      const result = page.getByText("Actualités", { exact: true });
      if (translation) expect(await translation.ready).toBe(200);
      else await result.waitFor();
      held.release();
      await expect
        .poll(() =>
          page.getByRole("button", { name: "Next article (J)", exact: true }).first().isEnabled(),
        )
        .toBe(true);
      translation?.release();
      await expect.poll(() => result.isVisible()).toBe(true);
    } finally {
      held.release();
      await page.close();
      database.settings.updateSettings(1, { translationLanguage: previous });
    }
  },
  30000,
);

it.each([320, 1280])(
  "keeps a long custom prompt inside the article menu at %i px",
  async (width) => {
    const prompt = {
      id: crypto.randomUUID(),
      name: "InternationalFinancialReportingStandards_2026_AnnualComparison",
      prompt: "Compare this report to last year's findings.",
    };
    database.settings.updateSettings(1, { customPromptChanges: [{ add: prompt }] });
    const page = await openArticle(0);
    try {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole("button", { name: "Choose an AI action" }).click();
      const menu = page.getByRole("menu", { name: "AI actions" });
      await menu.getByRole("menuitem", { name: prompt.name }).waitFor();
      const bounds = await menu.evaluate((popup) => {
        const { left, right } = popup.getBoundingClientRect();
        return {
          insideScreen: left >= 0 && right <= window.innerWidth,
          scrollsHorizontally: popup.scrollWidth > popup.clientWidth,
        };
      });
      expect(bounds).toEqual({ insideScreen: true, scrollsHorizontally: false });
    } finally {
      await page.close();
      database.settings.updateSettings(1, { customPromptChanges: [{ remove: prompt }] });
    }
  },
);
