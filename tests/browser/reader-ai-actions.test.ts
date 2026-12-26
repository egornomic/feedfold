import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { createAiProviders } from "../../src/server/features/ai/providers.js";
import { AiService } from "../../src/server/features/ai/service.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { replacePrompts, saveSummary } from "../helpers/prompts.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { launchBrowser } from "./diagnostics.js";
import { startBrowserServer } from "./vite-server.js";

let directory: string;
let database: AppDatabase;
let provider: Server;
let app: Awaited<ReturnType<typeof createApp>>;
let vite: ViteDevServer;
let browser: Browser;
let context: BrowserContext;
let origin: string;
let backlog: ReturnType<typeof seedReaderBacklog>;
const providerDelays = new Map<string, number>();

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "feedfold-ai-actions-"));
  database = new AppDatabase(join(directory, "feedfold.db"));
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
      await new Promise((resolve) => setTimeout(resolve, providerDelays.get(name) ?? 300));
      const text = input.includes("Corrected article text") ? "Corrected result" : `${name} result`;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          status: "completed",
          output: [
            { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  app = await createApp({
    ...createApplicationServices({
      credentialCipher: null,
      database,
      aiService: new AiService(database, {
        credentialCipher: null,
        providers: createAiProviders({ openai: providerUrl }),
      }),
    }),
    authService: new AuthService(database.auth, 20, { registrationMode: "open" }),
  });
  const apiOrigin = await app.listen({ host: "127.0.0.1", port: 0 });
  ({ vite, origin } = await startBrowserServer(directory, apiOrigin));
  browser = await launchBrowser();
  context = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 900 } });
  const registered = await context.request.post("/api/auth/register", {
    data: { username: "ai-reader", password: "reader-password" },
  });
  expect(registered.status()).toBe(201);
  backlog = seedReaderBacklog(database, "AI actions", 20);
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
  await page.goto(`${origin}settings/ai`);
  await page.locator("#ai-api-key").fill("test-key");
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  await page.getByText("API key saved", { exact: false }).waitFor();
  await page.close();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  await app?.close();
  await new Promise((resolve) => provider?.close(resolve));
  database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}, 30_000);

async function openArticle(index: number): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${origin}feeds/${backlog.feed.id}/all`);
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

it("keeps a fact-check result after the article reloads", async () => {
  const page = await openArticle(1);
  try {
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    await runAction(page, "Fact-check");
    await panel(page).getByText("Fact-check result").waitFor();
    await reloadArticle(page, 2);
    expect(await shownResult(page)).toEqual({
      heading: "Fact-check",
      text: "Fact-check result",
    });
  } finally {
    await page.close();
  }
}, 30_000);

it("keeps the summary chosen again after another action replaced the saved result", async () => {
  const page = await openArticle(2);
  try {
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    await runAction(page, "Key ideas");
    await panel(page).getByText("Key ideas. result").waitFor();
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    await reloadArticle(page, 3);
    expect(await shownResult(page)).toEqual({ heading: "Summary", text: "Summary result" });
  } finally {
    await page.close();
  }
}, 30_000);

it("switches to another action while the first one is still running", async () => {
  providerDelays.set("Summary", 1500);
  const page = await openArticle(3);
  try {
    await runAction(page, "Summarize");
    await panel(page).getByText("Generating summary").waitFor();
    await runAction(page, "Fact-check");
    await panel(page).getByText("Running Fact-check").waitFor();
    await panel(page).getByText("Fact-check result").waitFor();
    // The slower summary finishes after the fact-check and must not take its place.
    await page.waitForResponse((response) => response.url().endsWith("/api/articles/4/summary"));
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await shownResult(page)).toEqual({
      heading: "Fact-check",
      text: "Fact-check result",
    });
    await runAction(page, "Summarize");
    await panel(page).getByText("Summary result").waitFor();
    expect(await panel(page).locator("h3").textContent()).toBe("Summary");
  } finally {
    providerDelays.clear();
    await page.close();
  }
}, 30_000);

it("shows the updated summary after switching away from it and back", async () => {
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
    await runAction(page, "Summarize");
    await panel(page).locator("h3", { hasText: "Summary" }).waitFor();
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

async function holdResponse(target: Page | BrowserContext, endpoint: string) {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await target.route(
    endpoint,
    async (route) => {
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return { ready: held.promise, release: release.resolve };
}

it("keeps the result for the full article when the feed summary arrives last", async () => {
  const id = 7;
  const page = await openArticle(id - 1);
  const endpoint = `**/api/articles/${id}/summary`;
  const pending = await holdResponse(page, endpoint);
  try {
    await runAction(page, "Summarize");
    await pending.ready;
    expect(database.articles.getArticle(1, id)?.aiSummary?.sourceKind).toBe("feed");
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
    pending.release();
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
  const endpoint = `**/api/articles/${id}/state`;
  const pending = await holdResponse(page, endpoint);
  try {
    await page.keyboard.press("s");
    await pending.ready;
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
    pending.release();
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
    const pending = download === "pending" ? await holdResponse(context, `**${endpoint}`) : null;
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
      pending?.release();
      await page.close();
      database.settings.updateSettings(1, { summaryPrompt: previous });
    }
  },
  30_000,
);
