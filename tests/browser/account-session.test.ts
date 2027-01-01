import type { Page } from "playwright-core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { enableVirtualPasskeys } from "../helpers/passkeys.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";
import { updateSettings } from "./settings-requests.js";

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

it.each(["before the prompt arrives", "with the prompt open"])(
  "lets the reader change sign-in methods again after leaving Account %s",
  async (timing) => {
    const page = await host.reader("pending-confirmation");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const account = page.getByRole("tab", { name: "Account", exact: true });
    const add = button("Add passkey");
    const prompt = page.getByRole("dialog", { name: "Authenticate to continue" });
    host.database.connection
      .prepare("UPDATE sessions SET recent_auth_at = ?")
      .run(new Date(0).toISOString());

    await page.goto("/articles/unread");
    await page.getByRole("button", { name: /^Settings/ }).click();
    await account.click();
    const challenge = host.holdResponse("/api/auth/passkeys/options");
    await add.click();
    expect(await challenge.ready).toBe(428);
    if (timing === "with the prompt open") {
      challenge.release();
      await prompt.waitFor();
    }
    await page.goBack();
    await page.waitForURL("**/settings");
    await expect.poll(() => prompt.isVisible()).toBe(false);
    await page.goBack();
    await page.waitForURL("**/articles/unread");
    challenge.release();
    await page.getByRole("button", { name: /^Settings/ }).click();
    await account.click();
    await add.waitFor();
    await expect.poll(() => add.isEnabled(), { timeout: 2500 }).toBe(true);
    await add.click();
    await prompt.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => add.isEnabled()).toBe(true);
    const credentials = await (await page.request.get("/api/auth/passkeys")).json();
    expect(credentials).toMatchObject({ hasPassword: true, passkeys: [] });
  },
);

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

it("can save a story and receive changes with six reader tabs open", async () => {
  const account = await host.readerContext("many-tabs");
  await addJournal(host.database, "https://journal.test");
  const save = (tab: Page) => tab.getByRole("button", { name: "Save spring", exact: true });
  async function openTab() {
    const tab = await account.newPage();
    await tab.goto("/articles/all");
    await save(tab).waitFor();
    return tab;
  }

  const first = await openTab();
  let last = first;
  // On HTTP/1.1 the tabs share a limited number of connections.
  for (let i = 1; i < 6; i++) last = await openTab();
  await save(first).click();
  const remove = last.getByRole("button", { name: "Remove spring from Saved", exact: true });
  await expect.poll(() => remove.isVisible(), { timeout: 5500 }).toBe(true);
  await remove.click();
  await expect.poll(() => save(first).isVisible()).toBe(true);
}, 30000);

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

it("returns to sign-in when the account page detects an expired session", async () => {
  const page = await host.reader("expired-settings");
  await page.goto("/settings/reading");
  const account = page.getByRole("tab", { name: "Account" });
  await account.waitFor();
  await page.context().clearCookies();
  const expired = page.waitForResponse(
    (response) => response.url().includes("/api/auth/") && response.status() === 401,
  );
  await account.click();
  await expired;
  await expect
    .poll(() => page.getByRole("heading", { name: "Sign in", exact: true }).isVisible())
    .toBe(true);
  expect(await page.getByRole("button", { name: "Log out expired-settings" }).isVisible()).toBe(
    false,
  );
}, 20000);

async function signInFromCover(page: Page, username: string) {
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const account = page.getByRole("region", { name: "Sign in", exact: true });
  await account.getByLabel("Username").fill(username);
  await account.getByLabel("Password", { exact: true }).fill("reader-password");
  await account.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: `Log out ${username}` }).waitFor();
}

it("keeps a late settings save out of the next reader's account on a shared browser", async () => {
  const first = await host.reader("previous-reader");
  const second = await host.readerContext("next-reader");
  await updateSettings(second, { translationLanguage: "German" });
  await updateSettings(first.context(), { summaryPrompt: "Summarize for our journal group" });
  await first.goto("/settings/reading");
  const language = first.getByRole("combobox", { name: "Translation language", exact: true });
  await language.fill("Japanese");
  await language.press("Escape");
  const delayed = host.holdResponse("/api/settings");
  const save = first.waitForRequest("**/api/settings");
  await first.getByRole("button", { name: "Save language", exact: true }).click();
  expect(await delayed.ready).toBe(200);
  try {
    await first.getByRole("button", { name: "Log out previous-reader" }).click();
    await signInFromCover(first, "next-reader");
    await first.getByRole("button", { name: /^Settings/ }).click();
    await first.getByRole("tab", { name: "Reading" }).click();
    expect(await language.inputValue()).toBe("German");
  } finally {
    delayed.release();
    const response = await (await save).response();
    await response?.finished();
  }
  await first.getByRole("tab", { name: "AI", exact: true }).click();
  await first.getByRole("button", { name: "Edit defaults" }).click();
  expect(await first.locator("#ai-summary-prompt").inputValue()).not.toContain("our journal group");
  await first.keyboard.press("Escape");
  await first.getByRole("tab", { name: "Reading" }).click();
  expect(await language.inputValue()).toBe("German");
  expect(
    (await (await first.request.get("/api/bootstrap")).json()).settings.translationLanguage,
  ).toBe("German");
}, 20000);

it("ignores an expired session response that arrives after the next reader signs in", async () => {
  const page = await host.reader("expired-reader");
  await (await host.readerContext("current-reader")).close();
  await page.goto("/settings/reading");
  const language = page.getByRole("combobox", { name: "Translation language", exact: true });
  await language.fill("French");
  await language.press("Escape");
  await page.context().clearCookies();
  const expired = host.holdResponse("/api/settings");
  const save = page.waitForRequest("**/api/settings");
  await page.getByRole("button", { name: "Save language", exact: true }).click();
  expect(await expired.ready).toBe(401);
  try {
    await page.getByRole("button", { name: "Log out expired-reader" }).click();
    await signInFromCover(page, "current-reader");
  } finally {
    expired.release();
    const response = await (await save).response();
    await response?.finished();
  }
  expect((await page.request.get("/api/auth/session")).status()).toBe(200);
  expect(await page.getByRole("button", { name: "Log out current-reader" }).isVisible()).toBe(true);
}, 20000);

it("keeps the active account's theme during startup after an older tab changes its theme", async () => {
  const first = await host.reader("earlier-theme");
  await first.goto("/settings/appearance");
  const dark = first.getByRole("button", { name: "Dark", exact: true });
  await dark.waitFor();
  const next = await first.context().newPage();
  const signup = await next.request.post("/api/auth/register", {
    data: { username: "next-theme", password: "reader-password" },
  });
  expect(signup.status()).toBe(201);
  await next.goto("/settings/appearance");
  const light = next.getByRole("button", { name: "Light", exact: true });
  await light.click();
  const theme = (page: Page) => page.locator("html").getAttribute("data-theme");
  await expect.poll(() => theme(next)).toBe("light");
  await dark.click();
  await expect.poll(() => theme(first)).toBe("dark");
  expect(await theme(next)).toBe("light");
  const session = host.holdResponse("/api/auth/session");
  try {
    await next.reload({ waitUntil: "domcontentloaded" });
    expect(await session.ready).toBe(200);
    await next.getByRole("main", { includeHidden: true }).waitFor({ state: "attached" });
    await next.getByRole("status", { name: "Loading", exact: true }).waitFor();
    expect(await theme(next)).toBe("light");
  } finally {
    session.release();
  }
  await light.waitFor();
  expect(await theme(next)).toBe("light");
}, 20000);

it("refuses live updates for a different account when a tab connects late", async () => {
  const page = await host.reader("early-reader");
  const connect = Promise.withResolvers<void>();
  await page.route("**/api/refresh/events?*", async (route) => {
    await connect.promise;
    await route.continue();
  });
  const updates = page.waitForResponse("**/api/refresh/events?*");
  try {
    await page.goto("/feeds");
    await page.getByRole("button", { name: "Log out early-reader" }).waitFor();
    const next = await page.context().newPage();
    const signup = await next.request.post("/api/auth/register", {
      data: { username: "later-reader", password: "reader-password" },
    });
    expect(signup.status()).toBe(201);
  } finally {
    connect.resolve();
  }
  expect((await updates).status()).toBe(401);
  await page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
  expect((await (await page.request.get("/api/auth/session")).json()).user.username).toBe(
    "later-reader",
  );
}, 20000);
