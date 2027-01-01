import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { launchBrowser } from "./diagnostics.js";
import { installResponseDelay } from "./response-delay.js";
import { startBrowserServer } from "./vite-server.js";

export async function startHostedReader(options?: Parameters<typeof createTestApp>[2]) {
  const directory = await mkdtemp(join(tmpdir(), "feedfold-browser-"));
  const database = new AppDatabase(":memory:");
  const auth = new AuthService(database.auth, 20, { registrationMode: "open", maxAccounts: 8 });
  const server = await createTestApp(database, auth, options);
  const holdResponse = installResponseDelay(server.app);
  const api = await server.app.listen({ host: "127.0.0.1", port: 0 });
  const { vite, origin: address } = await startBrowserServer(directory, api);
  // Chromium accepts passkeys on localhost but rejects an IP address.
  const origin = address.replace("127.0.0.1", "localhost");
  const browser = await launchBrowser();

  async function readerContext(username: string, viewport = { width: 1280, height: 900 }) {
    const context = await browser.newContext({ baseURL: origin, viewport });
    context.setDefaultTimeout(5000);
    const response = await context.request.post("/api/auth/register", {
      data: { username, password: "reader-password" },
    });
    expect(response.status()).toBe(201);
    return context;
  }

  return {
    database,
    origin,
    readerContext,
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
