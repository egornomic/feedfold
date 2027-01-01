import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { expect } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import type { ServicePolicy } from "../../src/server/service-policy.js";
import { createTestApp } from "../helpers/app.js";
import { launchBrowser } from "./diagnostics.js";
import { installResponseDelay } from "./response-delay.js";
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
  registrationMode?: "open" | "invite";
  servicePolicy?: ServicePolicy;
};

export async function startHostedReader({
  registrationMode = "open",
  servicePolicy,
  ...options
}: HostedReaderOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), "feedfold-browser-"));
  const database = new AppDatabase(":memory:", undefined, servicePolicy);
  const auth = new AuthService(database.auth, 20, { registrationMode, maxAccounts: 8 });
  const server = await createTestApp(database, auth, options);
  const holdResponse = installResponseDelay(server.app);
  const api = await server.app.listen({ host: "127.0.0.1", port: 0 });
  const { vite, origin: address } = await startBrowserServer(directory, api);
  // Chromium accepts passkeys on localhost but rejects an IP address.
  const origin = address.replace("127.0.0.1", "localhost");
  const browser = await launchBrowser();

  async function accountSession(
    action: "register" | "login",
    username: string,
    viewport = { width: 1280, height: 900 },
  ) {
    const context = await browser.newContext({ baseURL: origin, viewport });
    context.setDefaultTimeout(5000);
    const data = { username, password: "reader-password" };
    if (action === "register" && registrationMode === "invite") {
      // The first account exists before the server switches to invitation-only signups.
      await new AuthService(database.auth).register(username, data.password);
    }
    const login = action === "login" || registrationMode === "invite";
    const session = await context.request.post(login ? "/api/auth/login" : "/api/auth/register", {
      data,
    });
    expect(session.status()).toBe(login ? 200 : 201);
    return context;
  }

  const readerContext = (username: string, viewport?: { width: number; height: number }) =>
    accountSession("register", username, viewport);

  return {
    database,
    origin,
    readerContext,
    guest: () => browser.newPage({ baseURL: origin }),
    login: (username: string) => accountSession("login", username),
    holdResponse,
    async reader(username: string, viewport?: { width: number; height: number }) {
      const account = await readerContext(username, viewport);
      return account.newPage();
    },
    async close() {
      await browser.close();
      await vite.close();
      await server.close();
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
