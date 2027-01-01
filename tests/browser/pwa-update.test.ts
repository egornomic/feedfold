import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import type { Page } from "playwright-core";
import { build, type Plugin } from "vite";
import { afterAll, beforeAll, describe, it } from "vitest";
import { createTestApp } from "../helpers/app.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { afterTest, temporaryPath, testFixture } from "../helpers/resources.js";
import { installResponseDelay } from "../helpers/response-delay.js";
import { createTestAuth } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";
import { expectPageErrors, openBrowserContext } from "./diagnostics.js";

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

const oldReaderError = "This release needs the starred article count";
const oldSidebar = `
export function Sidebar({ bootstrap }) {
  const { starred } = bootstrap.counts;
  if (starred === undefined) throw new Error(${JSON.stringify(oldReaderError)});
  return <span>Starred {starred}</span>;
}
`;

function previousContract(release: "legacy" | "prompt" | "crashed" = "crashed"): Plugin {
  return {
    name: "previous-client-contract",
    enforce: "pre",
    load(id) {
      if (release !== "crashed" && id.endsWith("/src/client/main.tsx")) return legacyEntry;
      if (release !== "prompt" && id.endsWith("/features/navigation/sidebar.tsx"))
        return oldSidebar;
      return null;
    },
  };
}

let directory: string;
const accountDetails = { username: "release-reader", password: "release-reader-password" };

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "feedfold-release-"));
  const base = join(directory, "base");
  await mkdir(base);
  // The legacy build has the former prompt worker. The other builds use the production config.
  for (const release of ["legacy", "prompt"] as const) {
    await build({
      configFile: false,
      logLevel: "silent",
      define: { "import.meta.env.DEV": false, "import.meta.env.PROD": true },
      plugins: [previousContract(release), react()],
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
    await cp(join(directory, release), base, { recursive: true });
}, 60_000);

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
}, 30_000);

type Release = "legacy" | "prompt" | "crashed" | "previous" | "current";

// Only the compiled releases are shared. Each simulated rollout replaces
// its own files while the other tabs in that test stay connected.
const getRelease = testFixture(async ({ expect }) => {
  const deployed = temporaryPath("deployed");
  await cp(join(directory, "base"), deployed, { recursive: true });
  const database = openTestDatabase(":memory:");
  const owner = await createTestAuth(database).register(
    accountDetails.username,
    accountDetails.password,
  );
  if (!owner) throw new Error("Missing reader account");
  const auth = createTestAuth(database, { registrationMode: "invite", maxAccounts: 2 });
  const inviteCode = auth.invitations.create(owner.user.id).code;
  const server = await createTestApp(database, auth, { staticDir: deployed });
  afterTest(server.close);
  const delayResponse = installResponseDelay(server.app);
  const origin = await server.app.listen({ host: "127.0.0.1", port: 0 });
  seedReaderBacklog(database, "Release backlog", [
    {},
    { feedContentHtml: "<p>Continue reading through the update.</p>".repeat(80) },
    {},
  ]);
  database.articles.updateArticleState(1, 1, { isSaved: true });
  const deploy = (release: Release) => cp(join(directory, release), deployed, { recursive: true });
  return { origin, inviteCode, delayResponse, deploy, expect };
});

async function openPage(
  user: "reader" | "visitor",
  release: Release = "current",
  serviceWorkers: "allow" | "block" = "allow",
) {
  const { deploy, expect, origin } = getRelease();
  await deploy(release);
  const context = await openBrowserContext({ baseURL: origin, serviceWorkers });
  context.setDefaultTimeout(5000);
  if (user === "reader") {
    const response = await context.request.post("/api/auth/login", { data: accountDetails });
    expect(response.status()).toBe(200);
  }
  return { context, page: await context.newPage() };
}

async function controlled(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

async function openOffline(page: Page, path: string) {
  const { expect } = getRelease();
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
  const { expect } = getRelease();
  await expect
    .poll(() => cachedPaths(page))
    .toEqual(
      expect.arrayContaining([expect.stringMatching(/\.js$/), expect.stringMatching(/\.css$/)]),
    );
  expect(await cachedPaths(page, /^\/api\//)).toEqual([]);
}

async function expectReader(page: Page, route = "/articles/unread") {
  const { expect } = getRelease();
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
  const { expect } = getRelease();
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
      const { deploy, expect } = getRelease();
      const { context, page } = await openPage("reader", "previous");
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
      const atPosition = () =>
        pane.evaluate(
          (element, end) =>
            end
              ? Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= 1
              : element.scrollTop === 640,
          place === "end",
        );
      await detectRelease(page);
      await update.or(page.locator(".article-open-button:visible").first()).waitFor();
      expect(page.url()).toBe(article);
      await other.getByRole("button", { name: "Dismiss update" }).click();
      await noFurtherReloads(page, other);
      expect(await other.getByRole("button", { name: "Update", exact: true }).count()).toBe(0);
      expect(page.url()).toBe(article);
      expect(await atPosition()).toBe(true);
      expect(await script(page)).toBe(previous);
      await Promise.all([page.waitForEvent("load"), update.click()]);
      await pane.locator(".article-content p").first().waitFor();
      await expect.poll(atPosition).toBe(true);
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
    const { deploy, expect } = getRelease();
    const { context, page } = await openPage("reader", "legacy");
    expectPageErrors(oldReaderError, oldReaderError, oldReaderError);
    const crash = (tab: Page) =>
      tab.waitForEvent("pageerror", (error) => error.message === oldReaderError);
    const firstCrash = crash(page);
    await page.goto("/articles/unread", { waitUntil: "domcontentloaded" });
    await controlled(page);
    await firstCrash;
    expect(await page.getByRole("button", { name: "Update" }).count()).toBe(0);
    // The former release path installs a usable version but leaves it waiting for a lost button.
    await deploy("prompt");
    await detectRelease(page);
    await page.waitForFunction(
      async () => !!(await navigator.serviceWorker.getRegistration())?.waiting,
    );
    await Promise.all([crash(page), page.reload()]);
    expect(await page.getByRole("button", { name: "Update" }).isVisible()).toBe(false);

    // Keep the crashed app in one tab and another reader route in a second tab.
    const other = await context.newPage();
    await Promise.all([
      crash(other),
      other.goto("/articles/saved", { waitUntil: "domcontentloaded" }),
    ]);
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
    await noFurtherReloads(page, other);
  }, 20_000);

  it("keeps a recovery screen available after a render crash and loads the next release", async () => {
    const { deploy } = getRelease();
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
    const { expect } = getRelease();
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
    const { delayResponse, expect } = getRelease();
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
    const { expect } = getRelease();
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
    const { expect } = getRelease();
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
    const { delayResponse, expect, origin } = getRelease();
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
    const { expect, inviteCode, origin } = getRelease();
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
