import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { onboardingSources } from "../../src/client/features/auth/onboarding-sources.js";
import type { BootstrapData } from "../../src/shared/types.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { browser, database, origin } from "./reader-browser-fixture.js";

it("shows a failed sign-in and signs in after a retry", async () => {
  const visitor = await browser.newContext({ baseURL: origin });
  try {
    const page = await visitor.newPage();
    page.setDefaultTimeout(3000);
    await page.goto("/");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Sign in", exact: true });
    await dialog.getByRole("textbox", { name: "Username", exact: true }).fill("virtual-reader");
    await dialog.locator("#auth-password").fill("not-the-password");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await dialog.getByRole("alert").waitFor();

    expect(await dialog.getByRole("button", { name: "Sign in", exact: true }).isEnabled()).toBe(
      true,
    );
    await dialog.locator("#auth-password").fill("reader-password");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.locator(".reader-toolbar").waitFor();
  } finally {
    await visitor.close();
  }
});

async function register(page: Page, username: string) {
  await page.goto("/join");
  page.setDefaultTimeout(4000);
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page.locator("#auth-password").fill("reader-password");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByRole("button", { name: "Skip for now" }).waitFor();
}

it("saves suggestions from each selected source and resumes setup after a reload", async () => {
  const visitor = await browser.newContext({ baseURL: origin });
  try {
    const page = await visitor.newPage();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    // Give the server a current snapshot so subscribing never depends on a live publisher.
    for (const { suggestions } of Object.values(onboardingSources)) {
      for (const { title, siteUrl, feedUrl } of suggestions) {
        const feed = database.feeds.createFeed(1, { title, siteUrl, feedUrl });
        completeFeedRefresh(database.feeds, feed.id, {
          httpStatus: 200,
          etag: null,
          lastModified: null,
          parsed: { title, siteUrl, articles: [] },
        });
      }
    }
    await register(page, "mixed-reader");
    const website = page.getByRole("textbox", { name: "Website or feed URL" });
    await website.fill("example.com");
    await button("Add Dynomight").click();
    await button("YouTube channel").click();
    await button("Add Colin Furze").click();
    await button("Telegram channel").click();
    await button("Add Circuitry Passion").click();
    await button("X profile").click();
    await button("Add Naval Ravikant").press("Enter");
    await button("4 feeds added").waitFor();
    await expect.poll(() => button("Remove Naval Ravikant").isEnabled()).toBe(true);
    await page.keyboard.press("Enter");
    await button("3 feeds added").waitFor();
    await button("Add Naval Ravikant").click();
    await button("4 feeds added").waitFor();
    await button("Website or feed").click();
    expect(await website.inputValue()).toBe("example.com");
    await button("Remove Dynomight").click();
    await button("3 feeds added").waitFor();
    await button("Telegram channel").click();
    await page.reload();
    await button("Remove Circuitry Passion").waitFor();
    await button("3 feeds added").click();
    await button("Remove Colin Furze from youtube.com").click();
    await button("2 feeds added").click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      button("Import OPML").click(),
    ]);
    await chooser.setFiles({
      name: "subscriptions.opml",
      mimeType: "application/xml",
      buffer: Buffer.from(`<opml version="2.0"><body>
        <outline text="Reading"><outline text="Blog" xmlUrl="https://example.test/blog.xml"/></outline>
        <outline text="Telegram" xmlUrl="https://t.me/circuitry_passion"/>
        <outline text="Unavailable" xmlUrl="ftp://example.test/feed"/>
      </body></opml>`),
    });
    await button("3 feeds added").waitFor();
    await page.getByText("1 feed could not be imported").click();
    await page.getByText("Unavailable", { exact: true }).waitFor();
    await button("Start reading").click();
    await page.locator(".reader-toolbar").waitFor();
    await page.reload();
    await page.locator(".reader-toolbar").waitFor();
    const data = (await (await visitor.request.get("/api/bootstrap")).json()) as BootstrapData;
    expect(data.feeds.map((feed) => feed.feedUrl).sort()).toEqual([
      "https://example.test/blog.xml",
      "https://t.me/circuitry_passion",
      "https://x.com/naval/rss",
    ]);
    const imported = data.feeds.find((feed) => feed.title === "Blog");
    expect(data.folders.find((folder) => folder.id === imported?.folderId)?.name).toBe("Reading");
  } finally {
    await visitor.close();
  }
}, 30_000);

it.each(["Skip for now", "Escape"])(
  "lets a new reader skip all sources with %s and stay in the reader",
  async (action) => {
    const visitor = await browser.newContext({ baseURL: origin });
    try {
      const page = await visitor.newPage();
      await register(page, action === "Escape" ? "keyboard-reader" : "skip-reader");
      await page.getByRole("button", { name: "X profile" }).click();
      if (action === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        await page.getByRole("button", { name: action }).click();
      }
      await page.locator(".reader-toolbar").waitFor();
      await page.reload();
      await page.locator(".reader-toolbar").waitFor();
      const data = (await (await visitor.request.get("/api/bootstrap")).json()) as BootstrapData;
      expect(data.feeds).toEqual([]);
    } finally {
      await visitor.close();
    }
  },
  30_000,
);
