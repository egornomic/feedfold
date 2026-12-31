import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import type { ViteDevServer } from "vite";
import { afterAll, assert, beforeAll, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import type { Feed, WebFeedAnalysis } from "../../src/shared/types.js";
import { launchBrowser } from "./diagnostics.js";
import { startBrowserServer } from "./vite-server.js";

function group(label: string, titles: string[]) {
  return `<section id="${label}" aria-label="${label}">${titles
    .map(
      (title) =>
        `<article><h2><a href="/news/${title}">${title}</a></h2><p>An update from ${label}.</p></article>`,
    )
    .join("")}</section>`;
}
let mode: "old" | "unavailable" | "current" = "current";
const publisher = createServer((request, response) => {
  if (request.url !== "/updates") return response.writeHead(404).end();
  if (mode === "unavailable") return response.writeHead(503).end();
  response.setHeader("Content-Type", "text/html");
  const groups =
    mode === "old"
      ? group("Archive", ["Old", "Older", "Oldest"])
      : group("Cards", ["One", "Two", "Three", "Four"]) +
        group("Releases", ["Alpha", "Beta", "Gamma"]);
  return response.end(`<!doctype html><title>Changed page</title><main>${groups}</main>`);
});
let pageUrl: string;
let origin: string;
let directory: string;
let database: AppDatabase;
let services: ReturnType<typeof createApplicationServices>;
let app: Awaited<ReturnType<typeof createApp>>;
let vite: ViteDevServer;
let browser: Browser;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "feedfold-web-selections-"));
  await new Promise<void>((resolve) => publisher.listen(0, "127.0.0.1", resolve));
  pageUrl = `http://127.0.0.1:${(publisher.address() as AddressInfo).port}/updates`;
  database = new AppDatabase(":memory:");
  services = createApplicationServices({
    database,
    credentialCipher: null,
    feedFetcher: fetch,
    webFeed: { allowPrivateNetworks: true, settleQuietMs: 100, settleTimeoutMs: 1500 },
  });
  app = await createApp({
    ...services,
    authService: new AuthService(database.auth, 20, { registrationMode: "open", maxAccounts: 4 }),
  });
  const api = await app.listen({ host: "127.0.0.1", port: 0 });
  ({ vite, origin } = await startBrowserServer(directory, api));
  browser = await launchBrowser();
}, 20000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  await app?.close();
  await services?.refreshService.stop();
  await services?.webFeedService.close();
  database?.close();
  publisher.closeAllConnections();
  publisher.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function reader(username: string) {
  const page = await browser.newPage({ baseURL: origin, viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const response = await page.request.post("/api/auth/register", {
    data: { username, password: "reader-password" },
  });
  expect(response.status()).toBe(201);
  return page;
}

async function subscribe(page: Page, label: string) {
  const analysis = await page.request.post("/api/web-feeds/analyze", { data: { url: pageUrl } });
  expect(analysis.ok()).toBe(true);
  const { candidates } = (await analysis.json()) as WebFeedAnalysis;
  const candidate = candidates.find((item) => item.label === label);
  assert.isDefined(candidate);
  const response = await page.request.post("/api/feeds", {
    data: { sourceKind: "web", feedUrl: pageUrl, webConfig: candidate.config },
  });
  expect(response.ok()).toBe(true);
  const feed: Feed = await response.json();
  return { feed, candidate };
}

it("lets a reader follow two different groups on one page and blocks the same group twice", async () => {
  mode = "current";
  const page = await reader("groups");
  try {
    const { feed, candidate } = await subscribe(page, "Cards");
    expect(feed.webSelectionId).toBe(candidate.id);
    await page.goto(`${origin}feeds/add/${encodeURIComponent(pageUrl)}`);
    await page.getByRole("button", { name: "Set up web feed" }).click();
    await page.getByRole("button", { name: /Cards/ }).click();
    expect(await page.getByRole("button", { name: "Already added" }).isDisabled()).toBe(true);
    await page.getByText("Choose a different group").click();
    await page.getByRole("button", { name: /Releases/ }).click();
    await page.getByText("3 selected", { exact: true }).waitFor();
    const add = page.getByRole("button", { name: "Add web feed", exact: true });
    await expect.poll(() => add.isVisible()).toBe(true);
    const created = page.waitForResponse(
      (response) => response.url().endsWith("/api/feeds") && response.request().method() === "POST",
    );
    await add.click();
    expect((await created).status()).toBe(200);
    const { feeds } = await (await page.request.get("/api/bootstrap")).json();
    expect(feeds).toHaveLength(2);
    expect(feeds).toContainEqual(expect.objectContaining({ id: feed.id, totalCount: 4 }));
    expect(feeds).toContainEqual(expect.objectContaining({ feedUrl: pageUrl, totalCount: 3 }));
  } finally {
    await page.close();
  }
}, 20000);

it("keeps a manually selected group when retrying a failed web feed repair", async () => {
  mode = "old";
  const page = await reader("repairs");
  try {
    const { feed } = await subscribe(page, "Archive");
    mode = "current";
    const path = `/api/feeds/${feed.id}`;
    expect((await page.request.post(`${path}/refresh`)).ok()).toBe(true);
    const details = async (): Promise<Feed> => (await page.request.get(path)).json();
    await expect
      .poll(async () => (await details()).lastErrorKind, { timeout: 5000 })
      .toBe("selection_broken");
    mode = "unavailable";
    await page.goto(`${origin}feeds`);
    await page.getByRole("button", { name: "Repair", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const save = dialog.getByRole("button", { name: "Save selection", exact: true });
    await dialog.getByText(/HTTP 503/).waitFor();
    expect(await save.isDisabled()).toBe(true);

    mode = "current";
    await dialog.getByRole("button", { name: "Reload page", exact: true }).click();
    await dialog.getByText(/This page has changed/).waitFor();
    expect(await dialog.getByText(/HTTP 503/).count()).toBe(0);
    await dialog.getByText("Choose a different group").click();
    await dialog.getByRole("button", { name: /Cards Recommended/, pressed: true }).waitFor();
    await dialog.getByRole("button", { name: /Releases/ }).click();
    mode = "unavailable";
    await save.click();
    await dialog.getByText(/HTTP 503/).waitFor();
    expect((await details()).lastErrorKind).toBe("selection_broken");

    mode = "current";
    await save.click();
    await page.getByText("Page selection updated for Changed page", { exact: true }).waitFor();
    await dialog.waitFor({ state: "hidden" });
    expect(await details()).toMatchObject({ lastErrorKind: null, lastMatchCount: 3 });
    const result = await page.request.get(`/api/articles?state=all&feedId=${feed.id}`);
    const { articles } = await result.json();
    expect(articles.map((item: { title: string }) => item.title)).toEqual(
      expect.arrayContaining(["Alpha", "Beta", "Gamma"]),
    );
  } finally {
    await page.close();
  }
}, 20000);

it("explains and preserves saved articles when unsubscribing from a feed", async () => {
  mode = "current";
  const page = await reader("bookmarks");
  try {
    await subscribe(page, "Cards");
    const {
      articles: [entry],
    } = await (await page.request.get("/api/articles?state=all")).json();
    const saved = await page.request.patch(`/api/articles/${entry.id}/state`, {
      data: { isSaved: true },
    });
    expect(saved.ok()).toBe(true);
    await page.goto(`${origin}feeds`);
    await page.getByRole("button", { name: "Changed page actions" }).click();
    await page.getByRole("menuitem", { name: "Unsubscribe from feed" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    expect.soft(await dialog.innerText()).toMatch(/keep your saved articles/i);
    await dialog.getByRole("button", { name: "Unsubscribe from feed" }).click();
    await dialog.waitFor({ state: "hidden" });
    expect((await (await page.request.get("/api/bootstrap")).json()).feeds).toEqual([]);
    const { articles } = await (await page.request.get("/api/articles?state=saved")).json();
    expect(articles).toMatchObject([{ id: entry.id, title: entry.title }]);
  } finally {
    await page.close();
  }
}, 20000);

it("checks for changes from another session each time a reader opens feed settings", async () => {
  mode = "current";
  const page = await reader("switchdevices");
  try {
    const { feed } = await subscribe(page, "Cards");
    await page.goto(`${origin}feeds`);
    const dialog = page.getByRole("dialog");
    async function settings() {
      await page.getByRole("button", { name: "Changed page actions" }).click();
      await page.getByRole("menuitem", { name: "Feed settings" }).click();
      await dialog.waitFor();
    }
    await settings();
    await dialog.getByRole("button", { name: "Pause feed" }).waitFor();
    await expect
      .poll(() => dialog.getByRole("button", { name: "Pause feed" }).isEnabled())
      .toBe(true);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });

    // Another process writes the library without sending this tab a refresh event.
    const user = database.auth.findEnabledUser("switchdevices");
    assert.isNotNull(user);
    database.feeds.updateFeed(user.id, feed.id, { paused: true });

    await settings();
    await expect
      .poll(() => dialog.getByRole("button", { name: "Resume feed" }).isVisible())
      .toBe(true);
  } finally {
    await page.close();
  }
}, 20000);
