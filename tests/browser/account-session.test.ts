import { afterAll, beforeAll, expect, it } from "vitest";
import { startHostedReader } from "./hosted-reader.js";

let host: Awaited<ReturnType<typeof startHostedReader>>;
beforeAll(async () => {
  host = await startHostedReader();
}, 20000);
afterAll(async () => host?.close());

it("keeps the saved AI key when the reader cancels verification for account deletion", async () => {
  const page = await host.reader("keep-account");
  try {
    await page.goto("/settings/ai");
    await page.locator("#ai-api-key").fill(crypto.randomUUID());
    await page.getByRole("button", { name: "Save key", exact: true }).click();
    const replace = page.getByRole("button", { name: "Replace key", exact: true });
    await replace.waitFor();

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
    await page.close();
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
    await page.close();
  }
}, 20000);
