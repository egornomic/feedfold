import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  _electron,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  type Page,
} from "playwright-core";
import type { ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { fetchFrom } from "../helpers/publisher.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { launchBrowser } from "./diagnostics.js";
import { mediaRoutes, registerReaderMedia } from "./reader-media.js";
import { installResponseDelay } from "./response-delay.js";
import { startBrowserServer } from "./vite-server.js";

declare module "vitest" {
  interface TaskMeta {
    youtube?: boolean;
  }
}

export const desktopAppPath = process.env.FEEDFOLD_DESKTOP_TEST_APP;
export let desktop: ElectronApplication | undefined;
let directory: string;
export let database: AppDatabase;
export let server: Awaited<ReturnType<typeof createTestApp>>;
let vite: ViteDevServer;
export let browser: Browser;
export let context: BrowserContext;
export let readerApi: APIRequestContext;
export let holdResponse: ReturnType<typeof installResponseDelay>;
export let origin: string;
export let backlog: ReturnType<typeof seedReaderBacklog>;
export let other: ReturnType<typeof seedReaderBacklog>;

const viewport = { width: 1280, height: 900 };
let initialDatabase: Buffer;
let initialBrowserState: Awaited<ReturnType<BrowserContext["storageState"]>>;
let apiPort: number;

async function startApi(port: number, youtube = false) {
  database = new AppDatabase(join(directory, "feedfold.db"));
  server = await createTestApp(
    database,
    new AuthService(database.auth, 20, { registrationMode: "open", maxAccounts: 4 }),
    {
      ...(youtube && { youtubeOrigin: origin }),
      fetchSource: (url, init) => fetchFrom(apiOrigin)(url, init),
    },
  );
  holdResponse = installResponseDelay(server.app);
  await registerReaderMedia(server.app);
  const apiOrigin = await server.app.listen({ host: "127.0.0.1", port });
  return apiOrigin;
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "feedfold-virtual-"));
  const apiOrigin = await startApi(0);
  apiPort = Number(new URL(apiOrigin).port);
  ({ vite, origin } = await startBrowserServer(directory, apiOrigin, {
    extraRoutes: mediaRoutes,
  }));
  browser = await launchBrowser();
  context = await browser.newContext({ baseURL: origin, viewport });
  // Electron reads the same SQLite database through IPC. Keep the signed-in
  // HTTP client for checking the account's state in both hosts.
  readerApi = context.request;
  const response = await readerApi.post("/api/auth/register", {
    data: { username: "virtual-reader", password: "reader-password" },
  });
  expect(response.status()).toBe(201);
  backlog = seedReaderBacklog(database, "Virtualization backlog", 1200, apiOrigin);
  database.connection.prepare("UPDATE articles SET media_json = ? WHERE id = 2").run(
    JSON.stringify({
      type: "video",
      provider: "youtube",
      embedUrl: `${origin}player`,
      durationSeconds: null,
      viewCount: null,
    }),
  );
  other = seedReaderBacklog(database, "Other queue", 150);
  database.settings.updateSettings(1, { markReadOnScroll: true, singleKeyShortcuts: true });
  if (desktopAppPath) {
    desktop = await _electron.launch({
      args: [desktopAppPath],
      env: {
        ...process.env,
        FEEDFOLD_DESKTOP_USER_DATA: directory,
        FEEDFOLD_DESKTOP_DEV_URL: origin,
      },
    });
    context = desktop.context();
    await (await desktop.firstWindow()).locator(".reader-toolbar").waitFor();
  } else {
    // Compile and load the reader during setup, outside the first scenario's time budget.
    const page = await open("magazine");
    await page.close();
  }
  await enableUnreadCounts(context, await desktop?.firstWindow());
  if (!desktopAppPath) {
    // Capture the signed-in reader once. Each test can then change feeds and preferences freely.
    initialDatabase = database.connection.serialize();
    initialBrowserState = await context.storageState();
  }
}, 30_000);

beforeEach(async ({ task }) => {
  if (desktopAppPath) return;
  await context.close();
  await server.close();
  database.close();
  // Keep the Vite proxy and media URLs pointing to the same API.
  await writeFile(join(directory, "feedfold.db"), initialDatabase);
  await startApi(apiPort, task.meta.youtube);
  context = await browser.newContext({
    baseURL: origin,
    viewport,
    storageState: initialBrowserState,
  });
  readerApi = context.request;
}, 30_000);

export async function enableUnreadCounts(device: BrowserContext, window?: Page) {
  const settings = window ?? (await device.newPage());
  await settings.goto(`${origin}settings`);
  const counts = settings.getByRole("switch", { name: "Show unread counts" });
  expect(await counts.getAttribute("aria-checked")).toBe("false");
  await counts.click();
  if (window) await settings.goto(origin);
  else await settings.close();
}

afterAll(async () => {
  await desktop?.close();
  await browser?.close();
  await vite?.close();
  await server?.close();
  database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}, 30_000);

export async function open(mode: "magazine" | "grouped") {
  if (desktop && desktop.windows().length === 0)
    await desktop.evaluate(({ app }) => {
      app.emit("activate");
    });
  const page = desktop ? await desktop.firstWindow() : await context.newPage();
  // Exercise asynchronous mode changes even on a fast development machine.
  await page.route(/\/api\/articles(?:\?|\/)/, async (route) => {
    if (route.request().method() === "GET")
      await new Promise((resolve) => setTimeout(resolve, 250));
    await route.continue();
  });
  page.setDefaultTimeout(5000);
  if (desktop) await page.locator(".reader-toolbar").waitFor();
  await page.goto(`${origin}feeds/${backlog.feed.id}/all`, { waitUntil: "domcontentloaded" });
  await page
    .getByRole("button", {
      name: mode === "magazine" ? "Magazine view" : "Grouped view",
      exact: true,
    })
    .click();
  await page
    .locator(`.reading-workspace.mode-${mode}[aria-busy="false"] .virtual-article-row`)
    .first()
    .waitFor();
  return page;
}
export const surface = (page: Page) => page.locator("[data-virtuoso-scroller=true]");
export async function bottom(page: Page) {
  await surface(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
}
export async function anchor(page: Page) {
  return surface(page).evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>(".virtual-article-row")].find(
      (item) => item.getBoundingClientRect().bottom > top,
    );
    return { id: row?.dataset.articleId, top: (row?.getBoundingClientRect().top ?? top) - top };
  });
}
export async function settle(page: Page) {
  await page.waitForTimeout(150);
}
