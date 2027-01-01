import type { BrowserContextOptions, Page } from "playwright-core";
import { expect } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import type { AuthOptions } from "../../src/server/features/auth/service.js";
import type { ServicePolicy } from "../../src/server/service-policy.js";
import { createTestApp } from "../helpers/app.js";
import { afterTest } from "../helpers/resources.js";
import { installResponseDelay } from "../helpers/response-delay.js";
import { createTestAuth } from "../helpers/session.js";
import { launchBrowser } from "./diagnostics.js";
import { startBrowserServer } from "./vite-server.js";

export async function register(page: Page, username: string) {
  await page.goto("/join");
  page.setDefaultTimeout(4000);
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page.locator("#auth-password").fill("reader-password");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByRole("button", { name: /Skip for now|Start reading/ }).waitFor();
}

type HostedReaderOptions = NonNullable<Parameters<typeof createTestApp>[2]> & {
  auth?: AuthOptions;
  servicePolicy?: ServicePolicy;
};

export async function startHostedReader({
  auth = {},
  servicePolicy,
  ...options
}: HostedReaderOptions = {}) {
  await using resources = new AsyncDisposableStack();
  const database = new AppDatabase(":memory:", undefined, servicePolicy);
  resources.defer(() => database.close());
  const server = await createTestApp(
    database,
    createTestAuth(database, { maxAccounts: 8, ...auth }),
    options,
  );
  resources.defer(server.close);
  const holdResponse = installResponseDelay(server.app);
  const api = await server.app.listen({ host: "127.0.0.1", port: 0 });
  const site = await startBrowserServer(api);
  resources.defer(site.close);
  // Chromium accepts passkeys on localhost but rejects an IP address.
  const origin = site.origin.replace("127.0.0.1", "localhost");
  const browser = await launchBrowser();
  resources.defer(() => browser.close());

  async function accountSession(
    action: "register" | "login",
    username: string,
    settings: BrowserContextOptions = {},
  ) {
    const context = await browser.newContext({ baseURL: origin, ...settings });
    context.setDefaultTimeout(5000);
    const data = { username, password: "reader-password" };
    if (action === "register" && auth.registrationMode === "invite") {
      // The first account exists before the server switches to invitation-only signups.
      await createTestAuth(database).register(username, data.password);
    }
    const login = action === "login" || auth.registrationMode === "invite";
    const session = await context.request.post(login ? "/api/auth/login" : "/api/auth/register", {
      data,
    });
    expect(session.status()).toBe(login ? 200 : 201);
    return context;
  }

  const readerContext = (username: string, settings?: BrowserContextOptions) =>
    accountSession("register", username, settings);

  const lifetime = resources.move();
  return {
    database,
    origin,
    readerContext,
    guest: () => browser.newPage({ baseURL: origin }),
    login: (username: string) => accountSession("login", username),
    holdResponse,
    async reader(username: string, viewport = { width: 1280, height: 900 }) {
      const account = await readerContext(username, { viewport });
      return account.newPage();
    },
    close: () => lifetime.disposeAsync(),
  };
}

export async function openTestReader(options?: HostedReaderOptions) {
  const { close, ...host } = await startHostedReader(options);
  afterTest(close);
  return host;
}
