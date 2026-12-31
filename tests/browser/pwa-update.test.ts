import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import type { Browser, Page } from "playwright-core";
import { build, type Plugin } from "vite";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { expectPageErrors, launchBrowser } from "./diagnostics.js";
import { installResponseDelay } from "./response-delay.js";

// Re-create the old client contract and its shared React root, without changing the live API.
const legacyEntry = `
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
const registration = navigator.serviceWorker.register("/sw.js");
import { App } from "./app/app";
function Updates() {
  return <button onClick={async () => (await registration).waiting?.postMessage("activate")}>Update</button>;
}
createRoot(document.getElementById("root")).render(
  <StrictMode><App /><Updates /></StrictMode>
);
`;

function previousContract(legacy = false, oldCount = true): Plugin {
  return {
    name: "previous-client-contract",
    enforce: "pre",
    transform(code, id) {
      if (legacy && id.endsWith("/src/client/main.tsx")) return legacyEntry;
      if (oldCount && id.endsWith("/features/navigation/sidebar.tsx"))
        return code.replace("bootstrap.counts.saved", "bootstrap.counts.starred.toLocaleString()");
      return null;
    },
  };
}

let directory: string;
let deployed: string;
let database: AppDatabase;
let server: Awaited<ReturnType<typeof createTestApp>>;
let delayResponse: ReturnType<typeof installResponseDelay>;
let browser: Browser;
let origin: string;
let inviteCode: string;
const accountDetails = { username: "release-reader", password: "release-reader-password" };

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "feedfold-release-"));
  deployed = join(directory, "deployed");
  await mkdir(deployed);
  // The legacy build has the former prompt worker. The other builds use the production config.
  for (const release of ["legacy", "prompt"]) {
    await build({
      configFile: false,
      logLevel: "silent",
      define: { "import.meta.env.DEV": false, "import.meta.env.PROD": true },
      plugins: [previousContract(true, release === "legacy"), react()],
      build: { outDir: join(directory, release) },
    });
    await writeFile(
      join(directory, release, "sw.js"),
      `
      const cache = caches.open("${release}");
      self.addEventListener("install", event => event.waitUntil(cache.then(c => c.add("/index.html"))));
      self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
      self.addEventListener("message", event => {
        if (event.data === "activate") self.skipWaiting();
      });
      self.addEventListener("fetch", event => {
        if (event.request.mode === "navigate") event.respondWith(cache.then(c => c.match("/index.html")));
      });
    `,
    );
  }
  for (const release of ["crashed", "previous", "current"]) {
    await build({
      logLevel: "silent",
      define: { "import.meta.env.DEV": false, "import.meta.env.PROD": true },
      plugins: release === "crashed" ? [previousContract()] : [],
      build: {
        outDir: join(directory, release),
        rolldownOptions: {
          output: release === "previous" ? { entryFileNames: "assets/previous-[hash].js" } : {},
        },
      },
    });
  }
  // Register the assets from all releases before Fastify enumerates its static routes.
  for (const release of ["current", "previous", "crashed", "prompt", "legacy"])
    await cp(join(directory, release), deployed, { recursive: true });
  database = new AppDatabase(join(directory, "feedfold.db"));
  const owner = await new AuthService(database.auth).register(
    accountDetails.username,
    accountDetails.password,
  );
  if (!owner) throw new Error("Missing reader account");
  const auth = new AuthService(database.auth, 20, { registrationMode: "invite", maxAccounts: 2 });
  inviteCode = auth.createInvitation(owner.user.id).code;
  server = await createTestApp(database, auth, { staticDir: deployed });
  delayResponse = installResponseDelay(server.app);
  origin = await server.app.listen({ host: "127.0.0.1", port: 0 });
  browser = await launchBrowser();
  seedReaderBacklog(database, "Release backlog", [
    {},
    { feedContentHtml: "<p>Continue reading through the update.</p>".repeat(80) },
    {},
  ]);
  database.articles.updateArticleState(1, 1, { isSaved: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}, 30_000);

type Release = "legacy" | "prompt" | "crashed" | "previous" | "current";

async function deploy(release: Release) {
  await cp(join(directory, release), deployed, { recursive: true });
}

async function openPage(
  user: "reader" | "visitor",
  release: Release = "current",
  serviceWorkers: "allow" | "block" = "allow",
) {
  await deploy(release);
  const context = await browser.newContext({ baseURL: origin, serviceWorkers });
  onTestFinished(() => context.close());
  context.setDefaultTimeout(5000);
  if (user === "reader") {
    const response = await context.request.post("/api/auth/login", { data: accountDetails });
    expect(response.status()).toBe(200);
    const bootstrap = await context.request.get("/api/bootstrap");
    const { counts } = await bootstrap.json();
    expect(counts).toMatchObject({ unread: 3, saved: 1 });
    expect(counts).not.toHaveProperty("starred");
  }
  return { context, page: await context.newPage() };
}

async function controlled(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

async function openOffline(page: Page, path: string) {
  await page.context().setOffline(true);
  const shell = await page.goto(path, { waitUntil: "domcontentloaded" }).catch((error: Error) => {
    if (error.message.includes("net::ERR_INTERNET_DISCONNECTED")) {
      expect.fail("The saved app did not open offline.");
    }
    throw error;
  });
  expect(shell?.fromServiceWorker()).toBe(true);
  expect(shell?.ok()).toBe(true);
}

const readerAsset = /\/assets\/reader-[\w-]{8}\.(js|css)$/;

async function cachedPaths(page: Page, pattern = readerAsset) {
  const paths = await page.evaluate(async () => {
    const paths = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return paths;
  });
  return paths.filter((path) => pattern.test(path));
}

async function expectCachedReader(page: Page) {
  await expect
    .poll(() => cachedPaths(page))
    .toEqual(
      expect.arrayContaining([expect.stringMatching(/\.js$/), expect.stringMatching(/\.css$/)]),
    );
  expect(await cachedPaths(page, /^\/api\//)).toEqual([]);
}

async function expectReader(page: Page, route = "/articles/unread") {
  await page.locator(".reader-toolbar").waitFor();
  expect(new URL(page.url()).pathname).toBe(route);
  expect(await page.getByRole("button", { name: "Saved 1 g s" }).count()).toBe(1);
  expect(await page.locator(".sidebar-account").textContent()).toContain("release-reader");
}

async function loadReader(path: string) {
  const { context, page } = await openPage("reader");
  await page.goto(path);
  await controlled(page);
  await expectReader(page);
  await expectCachedReader(page);
  return { context, page };
}

async function detectRelease(page: Page) {
  // Trigger the same check browsers make when a controlled page is opened again.
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())?.update();
  });
}

async function noFurtherReloads(first: Page, ...others: Page[]) {
  const pages = [first, ...others];
  const navigations: string[] = [];
  for (const page of pages)
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations.push(page.url());
    });
  await Promise.all(pages.map(detectRelease));
  await first.context().request.get("/api/bootstrap");
  // Worker events are asynchronous; allow another activation/reload to become observable.
  await first.waitForTimeout(500);
  expect(navigations).toEqual([]);
}

describe("release recovery against the current API", () => {
  it.each(["middle", "end"])(
    "resumes at the %s of an article only in the tab that chose Update",
    async (place) => {
      const { context, page } = await openPage("reader", "previous");
      onTestFinished(() => {
        database.articles.updateArticleState(1, 2, { isRead: false });
      });
      await page.goto("/articles/unread");
      await controlled(page);
      await expectReader(page);
      const other = await context.newPage();
      await other.goto("/articles/saved");
      await expectReader(other, "/articles/saved");
      const script = (tab: Page) => tab.locator('script[type="module"]').getAttribute("src");
      const previous = await script(page);
      const update = page.getByRole("button", { name: "Update", exact: true });
      expect(await update.count()).toBe(0);
      await deploy("current");
      await page.locator(".article-open-button").nth(1).click();
      const pane = page.locator(".article-swipe-layer.is-active");
      await pane.locator(".article-content p").first().waitFor();
      const article = page.url();
      await pane.evaluate((element, end) => {
        element.scrollTop = end ? element.scrollHeight : 640;
      }, place === "end");
      const position = () =>
        pane.evaluate(
          (element, end) =>
            end
              ? element.scrollHeight - element.clientHeight - element.scrollTop
              : element.scrollTop,
          place === "end",
        );
      const expected = place === "end" ? 0 : 640;
      await detectRelease(page);
      await update.or(page.locator(".article-open-button:visible").first()).waitFor();
      expect(page.url()).toBe(article);
      await other.getByRole("button", { name: "Dismiss update" }).click();
      await noFurtherReloads(page, other);
      expect(await other.getByRole("button", { name: "Update", exact: true }).count()).toBe(0);
      expect(page.url()).toBe(article);
      expect(await position()).toBe(expected);
      expect(await script(page)).toBe(previous);
      await Promise.all([page.waitForEvent("load"), update.click()]);
      await pane.locator(".article-content p").first().waitFor();
      await expect.poll(position).toBe(expected);
      expect(page.url()).toBe(article);
      expect(await script(page)).not.toBe(previous);
      expect(await update.count()).toBe(0);
      expect(await script(other)).toBe(previous);
      await other.reload();
      await expectReader(other, "/articles/saved");
      expect(await script(other)).toBe(await script(page));
    },
    20_000,
  );

  it("lets a normal reload replace a crashed cached app that lost its update button", async () => {
    const { context, page } = await openPage("reader", "legacy");
    const crash = "Cannot read properties of undefined (reading 'toLocaleString')";
    expectPageErrors(crash, crash, crash);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/articles/unread", { waitUntil: "domcontentloaded" });
    await controlled(page);
    await expect.poll(() => errors).toContain(crash);
    expect(await page.locator("#root").textContent()).toBe("");
    expect(await page.getByRole("button", { name: "Update" }).count()).toBe(0);
    const cachedScript = await page.locator('script[type="module"]').getAttribute("src");
    // The former release path installs a usable version but leaves it waiting for a lost button.
    await deploy("prompt");
    await detectRelease(page);
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
    );
    await page.reload();
    await expect.poll(() => errors.length).toBe(2);
    expect(await page.locator("#root").textContent()).toBe("");

    // Keep the crashed app in one tab and another reader route in a second tab.
    const other = await context.newPage();
    await other.goto("/articles/saved", { waitUntil: "domcontentloaded" });
    await controlled(other);
    await deploy("current");
    await page.evaluate(async () => {
      const changed = new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), {
          once: true,
        }),
      );
      await (await navigator.serviceWorker.ready).update();
      await changed;
    });
    await Promise.all([page.reload(), other.reload()]);
    await expectReader(page);
    await expectReader(other, "/articles/saved");
    expect(await page.locator('script[type="module"]').getAttribute("src")).not.toBe(cachedScript);
    await noFurtherReloads(page, other);
  }, 20_000);

  it("keeps a recovery screen available after a render crash and loads the next release", async () => {
    const { page } = await openPage("reader", "crashed");
    await page.goto("/articles/unread", { waitUntil: "domcontentloaded" });
    await controlled(page);
    await page.getByRole("heading", { name: "feedfold is unavailable" }).waitFor();
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("heading", { name: "feedfold is unavailable" }).waitFor();
    await deploy("current");
    await detectRelease(page);
    await expectReader(page);
    await noFurtherReloads(page);
  }, 20_000);

  it("caches the reader on the first signed-in visit and restores the requested page after reconnecting", async () => {
    const { context, page } = await loadReader("/articles/unread");
    await openOffline(page, "/articles/saved");
    await page.getByRole("heading", { name: "feedfold is unavailable" }).waitFor();
    expect(await page.locator(".sidebar-account").count()).toBe(0);
    await expect(page.evaluate(() => fetch("/api/bootstrap"))).rejects.toThrow("Failed to fetch");
    await context.setOffline(false);
    await page.getByRole("button", { name: "Try again" }).click();
    await expectReader(page, "/articles/saved");
  });

  it("loads the cached reader and requested articles while confirming a returning session", async () => {
    const { page } = await loadReader("/");
    await page.reload();
    await expectReader(page);
    await noFurtherReloads(page);
    const session = delayResponse("/api/auth/session");
    const reader = page.waitForResponse(
      (response) => readerAsset.test(response.url()) && response.url().endsWith(".js"),
    );
    const articles = page.waitForResponse("**/api/articles?*");
    await page.goto("/articles/saved", { waitUntil: "domcontentloaded" });
    expect(await session.ready).toBe(200);
    expect((await reader).fromServiceWorker()).toBe(true);
    expect((await (await articles).json()).articles).toHaveLength(1);
    expect(await page.locator(".sidebar-account, .article-open-button").count()).toBe(0);
    session.release();
    await expectReader(page, "/articles/saved");
  });

  it("downloads and caches the reader only after the visitor signs in", async () => {
    const { context, page } = await openPage("visitor");
    const downloads = new Set<string>();
    let sessionChecks = 0;
    context.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/auth/session") sessionChecks++;
      if (readerAsset.test(path)) downloads.add(path);
    });
    await page.goto("/");
    await controlled(page);
    await page.getByRole("list", { name: "What feedfold does" }).waitFor();
    await noFurtherReloads(page);
    expect(sessionChecks).toBe(0);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const account = page.getByRole("region", { name: "Sign in" });
    await account.getByLabel("Username").fill(accountDetails.username);
    await account.getByLabel("Password").fill(accountDetails.password);
    expect(downloads.size).toBe(0);
    expect(await cachedPaths(page)).toEqual([]);
    await account.getByRole("button", { name: "Sign in", exact: true }).click();
    await expectReader(page);
    expect(downloads.size).toBeGreaterThan(0);
    await expectCachedReader(page);
    await page.goto("/");
    await expectReader(page);
    expect(sessionChecks).toBe(1);
  });

  it("stops requesting reader data after a visit without the session cookie", async () => {
    const { context, page } = await openPage("reader", "current", "block");
    await page.goto("/");
    await expectReader(page);
    await context.clearCookies();
    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (["/api/articles", "/api/rules", "/api/auth/session"].includes(path)) requests.push(path);
    });
    await page.goto("/");
    await page.getByRole("list", { name: "What feedfold does" }).waitFor();
    await page.goto("/articles/saved");
    await page.getByLabel("Username").waitFor();
    expect(requests).toEqual([]);
  });

  it("lets a visitor leave a reloaded sign-in while the server is still sending the options", async () => {
    const { page } = await openPage("visitor");
    await page.goto("/");
    await controlled(page);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByLabel("Username").waitFor();
    expect(page.url()).toBe(new URL("/login", origin).href);
    const options = delayResponse("/api/auth/config");
    const response = await page.reload({ waitUntil: "domcontentloaded" });
    expect(response?.fromServiceWorker()).toBe(true);
    expect(await options.ready).toBe(200);
    await page.getByRole("status", { name: "Loading", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("list", { name: "What feedfold does" }).waitFor();
    expect(page.url()).toBe(new URL("/", origin).href);
    options.release();
    await page.goForward();
    await page.getByLabel("Username").waitFor();
    expect(page.url()).toBe(new URL("/login", origin).href);
  });

  it("keeps the invitation when a visitor opens it offline and retries after reconnecting", async () => {
    const { context, page } = await openPage("visitor");
    await page.goto("/");
    await controlled(page);
    await openOffline(page, `/join#${inviteCode}`);
    const retry = page.getByRole("button", { name: "Try again" });
    await retry.waitFor();
    await context.setOffline(false);
    await retry.click();
    await page.getByLabel("Username").fill("invited-reader");
    await page.getByLabel("Password").fill("invite-reader-password");
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    const skip = page.getByRole("button", { name: "Skip for now" });
    await skip.waitFor();
    expect(page.url()).toBe(new URL("/onboarding", origin).href);
    const resumed = await page.reload();
    expect(resumed?.fromServiceWorker()).toBe(true);
    await skip.waitFor();
    expect(await cachedPaths(page)).toEqual([]);
  });
});
