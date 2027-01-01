import type { Page } from "playwright-core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { enableVirtualPasskeys } from "../helpers/passkeys.js";
import { startHostedReader } from "./hosted-reader.js";

let host: Awaited<ReturnType<typeof startHostedReader>>;
beforeEach(async () => {
  host = await startHostedReader();
}, 20000);
afterEach(async () => host?.close());

async function saveDeviceKey(page: Page) {
  await page.goto("/settings/ai");
  await page.locator("#ai-api-key").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "Save key", exact: true }).click();
  const replace = page.getByRole("button", { name: "Replace key", exact: true });
  await replace.waitFor();

  return replace;
}

it("keeps the saved AI key when the reader cancels verification for account deletion", async () => {
  const page = await host.reader("keep-account");
  try {
    const replace = await saveDeviceKey(page);
    const reader = host.database.auth.findEnabledUser("keep-account");
    if (!reader) throw new Error("Missing reader");
    host.database.connection
      .prepare("UPDATE sessions SET recent_auth_at = ? WHERE user_id = ?")
      .run(new Date(0).toISOString(), reader.id);
    await page.goto("/settings/account");
    await page.getByRole("button", { name: "Delete account", exact: true }).click();
    const deletion = page.getByRole("dialog", { name: "Delete account" });
    await deletion.getByRole("button", { name: "Delete account" }).click();
    const verification = page.getByRole("dialog", { name: "Authenticate to continue" });
    await verification.getByRole("button", { name: "Cancel" }).click();
    await deletion.getByRole("button", { name: "Cancel" }).click();
    await page.goto("/settings/ai");
    await page.locator("#ai-api-key").waitFor();
    expect(await replace.isVisible()).toBe(true);
    expect((await page.request.get("/api/auth/session")).status()).toBe(200);
  } finally {
    await page.context().close();
  }
}, 20000);

it("shows a failed logout and lets the reader retry after reconnecting", async () => {
  const page = await host.reader("retry-logout");
  try {
    await page.goto("/settings/reading");
    const logout = page.getByRole("button", { name: "Log out retry-logout" });
    await logout.waitFor();
    await page.context().setOffline(true);
    const failed = page.waitForEvent("requestfailed", (request) =>
      request.url().endsWith("/api/auth/logout"),
    );
    await logout.click();
    await failed;
    await page.context().setOffline(false);
    expect((await page.request.get("/api/auth/session")).status()).toBe(200);
    await expect
      .poll(() => page.getByText(/could not log out/i).isVisible(), { timeout: 2000 })
      .toBe(true);
    await logout.click();
    await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    expect((await page.request.get("/api/auth/session")).status()).toBe(401);
  } finally {
    await page.context().close();
  }
}, 20000);

it("shows the current passkey after another device renames it and the reader removes the password", async () => {
  const page = await host.reader("passkey-reader");
  try {
    await enableVirtualPasskeys(page);
    await page.goto("/settings/account");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Add passkey").click();
    await page.getByText("Passkey added", { exact: true }).waitFor();
    const { passkeys } = await (await page.request.get("/api/auth/passkeys")).json();
    expect(passkeys).toHaveLength(1);
    const response = await page.request.patch(
      `/api/auth/passkeys/${encodeURIComponent(passkeys[0].id)}`,
      { data: { name: "Office laptop" } },
    );
    expect(response.status()).toBe(200);
    await button("Remove password").click();
    await button("Add password").waitFor();
    await expect.poll(() => button("Rename Office laptop").isVisible()).toBe(true);
    expect(await button("Remove Office laptop").isVisible()).toBe(false);
    await button("Rename Office laptop").click();
    await page.getByLabel("Passkey name", { exact: true }).fill("Home laptop");
    await button("Save passkey name").click();
    await button("Rename Home laptop").waitFor();
    const saved = await (await page.request.get("/api/auth/passkeys")).json();
    expect(saved).toMatchObject({ hasPassword: false, passkeys: [{ name: "Home laptop" }] });
  } finally {
    await page.context().close();
  }
}, 20000);

it("opens the reader with a full browser storage area without removing other site data", async () => {
  const page = await host.reader("full-storage");
  try {
    await page.goto("/api/auth/config");
    const filled = await page.evaluate(() => {
      // Another app on the same origin has used the remaining Web Storage quota.
      let used = "";
      for (let size = 1024 * 1024; size >= 1; size = Math.floor(size / 2)) {
        const part = "a".repeat(size);
        for (;;) {
          try {
            localStorage.setItem("other-app", used + part);
            used += part;
          } catch (error) {
            if (!(error instanceof DOMException && error.name === "QuotaExceededError")) {
              throw error;
            }
            break;
          }
        }
      }
      return used.length;
    });
    expect(filled).toBeGreaterThan(0);
    await page.goto("/settings/appearance");
    const dark = page.getByRole("button", { name: "Dark", exact: true });
    await expect.poll(() => dark.isVisible(), { timeout: 2500 }).toBe(true);
    await dark.click();
    expect(await dark.getAttribute("aria-pressed")).toBe("true");
    await page
      .getByText("Could not save your preferences. Changes apply only in this tab.")
      .waitFor();
    expect(await page.evaluate(() => localStorage.getItem("other-app")?.length)).toBe(filled);
    await page.evaluate(() => localStorage.removeItem("other-app"));
    const light = page.getByRole("button", { name: "Light", exact: true });
    await light.click();
    await page.reload();
    await light.waitFor();
    expect(await light.getAttribute("aria-pressed")).toBe("true");
    expect((await page.request.get("/api/auth/session")).status()).toBe(200);
  } finally {
    await page.context().close();
  }
}, 20000);

it("hides private reading data in a second tab when its session signs out", async () => {
  const page = await host.reader("shared-browser");
  const second = await page.context().newPage();
  try {
    await page.goto("/settings/reading");
    const connected = second.waitForResponse("**/api/refresh/events?*");
    await second.goto("/feeds");
    await connected;
    await second.getByRole("heading", { name: "Manage feeds" }).waitFor();
    await page.getByRole("button", { name: "Log out shared-browser" }).click();
    await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    expect((await second.request.get("/api/auth/session")).status()).toBe(401);
    await expect
      .poll(() => second.getByLabel("Username").isVisible(), { timeout: 3000 })
      .toBe(true);
    expect(await second.getByRole("heading", { name: "Manage feeds" }).isVisible()).toBe(false);
  } finally {
    await page.context().close();
  }
}, 20000);

it("prevents a second tab from restoring preferences after account deletion", async () => {
  const page = await host.reader("remove-preferences");
  const second = await page.context().newPage();
  try {
    await page.goto("/settings/appearance");
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await second.goto("/settings/appearance");
    await second.getByRole("button", { name: "Dark", exact: true, pressed: true }).waitFor();
    const accountItems = () =>
      page.evaluate(
        () => Object.keys(localStorage).filter((key) => key.startsWith("feedfold-account-")).length,
      );
    expect(await accountItems()).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "Account" }).click();
    await page.getByRole("button", { name: "Delete account", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Delete account" })
      .getByRole("button", { name: "Delete account" })
      .click();
    await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    await second.reload();
    await second.getByLabel("Username").waitFor();
    expect(await accountItems()).toBe(0);
  } finally {
    await page.context().close();
  }
}, 20000);

it("preserves the saved device key when the server cannot end the session", async () => {
  const page = await host.reader("retry-device");
  try {
    const replace = await saveDeviceKey(page);
    const logout = page.getByRole("button", { name: "Log out retry-device" });
    host.database.connection.exec(`
      CREATE TEMP TRIGGER reject_logout BEFORE DELETE ON sessions
      BEGIN SELECT RAISE(ABORT, 'session still in use'); END;
    `);
    const attempt = page.waitForResponse("**/api/auth/logout");
    await logout.click();
    expect((await attempt).status()).toBe(500);
    expect((await page.request.get("/api/auth/session")).status()).toBe(200);
    await page.goto("/settings/ai");
    await page.locator("#ai-api-key").waitFor();
    expect(await replace.isVisible()).toBe(true);

    host.database.connection.exec("DROP TRIGGER reject_logout");
    await logout.click();
    await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
    expect((await page.request.get("/api/auth/session")).status()).toBe(401);
  } finally {
    await page.context().close();
  }
}, 20000);
