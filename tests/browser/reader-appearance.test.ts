import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { AuthService } from "../../src/server/features/auth/service.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { browser, context, database, open, origin } from "./reader-browser-fixture.js";

function appearance(page: Page) {
  return page
    .locator(".brand-logo:visible")
    .first()
    .evaluate((element) => ({
      theme: document.documentElement.dataset.theme,
      palette: document.documentElement.dataset.palette,
      background: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(element).color,
      browserColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
    }));
}

it.each(["magazine", "grouped"] as const)(
  "scales full article text with the browser font size in %s view",
  async (mode) => {
    const page = await open(mode);
    try {
      await page.locator(".article-open-button").first().click();
      const article = page.locator(".article-swipe-layer.is-active");
      const paragraph = article.locator(".article-content p").first();
      const fontSize = () => paragraph.evaluate((element) => getComputedStyle(element).fontSize);
      const heading = article.locator(".article-header h2");
      const headingFontSize = () =>
        heading.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));

      expect(await fontSize()).toBe("18px");
      const originalHeadingSize = await headingFontSize();
      const browserSettings = await context.newCDPSession(page);
      await browserSettings.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
      expect(await headingFontSize()).toBeGreaterThan(originalHeadingSize);
      expect(await fontSize()).toBe("36px");

      await page.keyboard.press("]");
      await expect.poll(fontSize).toBe("38px");
      await page.reload();
      expect(await fontSize()).toBe("38px");
      await browserSettings.send("Page.setFontSizes", { fontSizes: { standard: 16 } });
      expect(await fontSize()).toBe("19px");

      await page.goto("/settings");
      await page.getByRole("button", { name: "Increase article text size" }).click();
      const sizeSetting = page.getByRole("status").filter({ hasText: /^\d+px$/ });
      expect(await sizeSetting.textContent()).toBe("20px");
      await page.getByRole("button", { name: "Decrease article text size" }).click();
      expect(await sizeSetting.textContent()).toBe("19px");
      await page.goBack();
      expect(await fontSize()).toBe("19px");
      await page.keyboard.press("[");
      await expect.poll(fontSize).toBe("18px");
    } finally {
      await page.close();
    }
  },
);

it.each([
  { theme: "light", palette: "sand", device: "dark" },
  { theme: "dark", palette: "codex", device: "light" },
  { theme: "auto", palette: "slate", device: "light" },
  { theme: "auto", palette: "sand", device: "dark" },
] as const)(
  "keeps $theme / $palette during session loading on a $device device",
  async (choice) => {
    const page = await open("magazine");
    let release = () => {};
    try {
      await page.emulateMedia({ colorScheme: choice.device });
      await page.goto("/settings");
      await page.getByRole("button", { name: new RegExp(`^${choice.theme}$`, "i") }).click();
      const mode = choice.theme === "auto" ? choice.device : choice.theme;
      await page
        .locator(`.color-palette-preview[data-theme="${mode}"][data-palette="${choice.palette}"]`)
        .click();
      const reader = await appearance(page);
      expect(reader.theme).toBe(mode);
      expect(reader.palette).toBe(choice.palette);

      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/api/auth/session", async (route) => {
        await held;
        await route.continue();
      });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("status", { name: "Loading", exact: true }).waitFor();
      const loading = await appearance(page);
      expect(loading).toEqual(reader);
      if (choice.theme === "auto") {
        const oppositeMode = choice.device === "light" ? "dark" : "light";
        await page.emulateMedia({ colorScheme: oppositeMode });
        await expect.poll(async () => (await appearance(page)).theme).toBe(oppositeMode);
        expect((await appearance(page)).browserColor).toBe((await appearance(page)).background);
      }
      release();
      await page.locator(".settings-page").waitFor();
      expect((await context.request.get("/api/auth/session")).status()).toBe(200);
    } finally {
      release();
      await page.close();
    }
  },
);

it("forgets the deleted account's appearance on the next startup", async () => {
  const account = await browser.newContext({ baseURL: origin, colorScheme: "light" });
  try {
    const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
    await auth.register("appearance-deletion", "appearance-password");
    const page = await account.newPage();
    page.setDefaultTimeout(5000);
    await page.goto("/");
    await page.locator(".homepage").waitFor();
    const defaults = await appearance(page);
    expect(defaults.theme).toBe("light");
    const login = await account.request.post("/api/auth/login", {
      data: { username: "appearance-deletion", password: "appearance-password" },
    });
    expect(login.status()).toBe(200);
    await page.goto("/settings");
    await page.locator(".settings-page").waitFor();
    expect(await appearance(page)).toMatchObject({
      theme: defaults.theme,
      palette: defaults.palette,
      background: defaults.background,
      browserColor: defaults.browserColor,
    });
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await page
      .getByRole("radiogroup", { name: "Dark theme", exact: true })
      .getByRole("radio", { name: "Sand", exact: true })
      .check();
    expect((await appearance(page)).palette).toBe("sand");

    await page.getByRole("tab", { name: "Account", exact: true }).click();
    await page.getByRole("button", { name: "Delete account", exact: true }).click();
    const deletion = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/auth/account") && response.request().method() === "DELETE",
    );
    await page
      .getByRole("dialog", { name: "Delete account", exact: true })
      .getByRole("button", { name: "Delete account", exact: true })
      .click();
    expect((await deletion).status()).toBe(204);
    await page.locator(".homepage").waitFor();
    expect((await account.request.get("/api/auth/session")).status()).toBe(401);

    await page.reload();
    await page.locator(".homepage").waitFor();
    expect(await appearance(page)).toEqual(defaults);
  } finally {
    await account.close();
  }
});

it("replaces unread counts with dots until the last article is read", async () => {
  const { feed } = seedReaderBacklog(database, "Occasional posts", 1);
  const folder = database.folders.createFolder(1, { name: "Essays" });
  database.feeds.updateFeed(1, feed.id, { folderId: folder.id });
  const page = await open("magazine");
  try {
    const path = `/feeds/${feed.id}/all`;
    const setting = page.getByRole("switch", { name: "Show unread counts" });
    await page.goto(path);
    await page.getByRole("button", { name: "1 Unread", exact: true }).waitFor();
    await page.goto("/settings");
    await setting.press("Space");
    expect(await setting.getAttribute("aria-checked")).toBe("false");
    await page.goto(path);
    const filter = page.getByRole("button", { name: "Unread", exact: true });
    await filter.waitFor();
    const folderButton = page.getByRole("button", { name: /Essays Unread articles/ });
    await folderButton.waitFor();
    const feedButton = page.getByRole("button", { name: /Occasional posts Unread articles/ });
    await feedButton.waitFor();
    await page.getByRole("button", { name: /^Feed Unread articles/ }).waitFor();
    await page.getByRole("button", { name: /^Saved 0/ }).waitFor();
    await page.keyboard.press("Control+k");
    const destination = page.getByRole("option", { name: /Occasional posts/ });
    await destination.waitFor();
    expect(await destination.innerText()).toContain("Unread articles");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Mark loaded articles as read" }).click();
    await folderButton.waitFor({ state: "hidden" });
    expect(await feedButton.count()).toBe(0);
    expect(await filter.isVisible()).toBe(true);
    await page.goto("/settings");
    await setting.click();
    await page.goto(path);
    await page.getByRole("button", { name: "0 Unread", exact: true }).waitFor();
  } finally {
    await page.close();
  }
});
