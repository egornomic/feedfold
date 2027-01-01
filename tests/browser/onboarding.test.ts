import type { Page, Request } from "playwright-core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { backlogArticles } from "../helpers/reader-backlog.js";
import { register, startHostedReader } from "./hosted-reader.js";

let host: Awaited<ReturnType<typeof startHostedReader>>;
beforeEach(async () => {
  host = await startHostedReader();
}, 20000);
afterEach(async () => host?.close());

it.each(["cookie removal", "an account switch"])(
  "returns to sign-in when setup loses the session after %s in another tab",
  async (change) => {
    const page = await host.guest();
    const setup = page.waitForResponse(
      (response) => response.url().endsWith("/api/rules") && response.request().method() === "POST",
    );
    await register(page, "setup-reader");
    expect((await setup).ok()).toBe(true);
    await expect
      .poll(() => page.getByRole("button", { name: "Import OPML" }).isEnabled())
      .toBe(true);
    if (change === "cookie removal") {
      await page.context().clearCookies();
      expect((await page.request.get("/api/auth/session")).status()).toBe(401);
    } else {
      const session = await page.request.post("/api/auth/register", {
        data: { username: "another-reader", password: "reader-password" },
      });
      expect(session.status()).toBe(201);
    }
    await page.getByRole("button", { name: "YouTube channel" }).click();
    await page.getByRole("heading", { name: "Sign in", exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Skip for now" }).isVisible()).toBe(false);
    await page.getByRole("button", { name: "Back to landing page" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Try the demo" }).waitFor();
    expect(new URL(page.url()).pathname).toBe("/");
  },
  20000,
);

it("lets a reader retry a failed Shorts rule in setup without adding it twice", async () => {
  const page = await host.guest();
  host.database.connection.exec(`
    CREATE TRIGGER reject_default_rule BEFORE INSERT ON rules
    BEGIN SELECT RAISE(ABORT, 'default rule write rejected'); END;
  `);
  await register(page, "setup-retry");
  const alert = page.getByRole("alert");
  await alert.waitFor();
  expect(await (await page.request.get("/api/rules")).json()).toEqual({ rules: [] });
  host.database.connection.exec("DROP TRIGGER reject_default_rule");
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect
    .poll(async () => (await page.request.get("/api/rules")).json())
    .toMatchObject({
      rules: [{ name: "Hide YouTube Shorts", enabled: true }],
    });
  expect(await alert.isVisible()).toBe(false);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Log out setup-retry" }).waitFor();
}, 20000);

// Only delay the outgoing request. Both tabs use the real API and database.
async function delayRules(page: Page, method: "GET" | "POST") {
  const slow = Promise.withResolvers<void>();
  await page.route("**/api/rules", async (route) => {
    if (route.request().method() === method) await slow.promise;
    await route.continue();
  });
  return slow.resolve;
}

function isRuleSave(request: Request) {
  return request.url().endsWith("/api/rules") && request.method() === "POST";
}

it("keeps a single Shorts filter when two tabs finish setting up the same account", async () => {
  const first = await host.guest();
  const release = await delayRules(first, "POST");
  const save = first.waitForRequest(isRuleSave);
  const rules = async () => (await (await first.request.get("/api/rules")).json()).rules;
  try {
    await register(first, "two-tabs");
    await save;
    const popup = first.waitForEvent("popup");
    await first.evaluate(() => {
      window.open(location.href, "_blank");
    });
    const second = await popup;
    await second.getByRole("button", { name: "Skip for now" }).waitFor();
    await expect.poll(rules).toHaveLength(1);
  } finally {
    release();
  }
  expect((await (await save).response())?.ok()).toBe(true);
  expect(await rules()).toMatchObject([{ name: "Hide YouTube Shorts", enabled: true }]);
}, 20000);

it("hides Shorts even when the reader skips setup before the filter list loads", async () => {
  const first = await host.guest();
  const release = await delayRules(first, "GET");
  try {
    await register(first, "fast-setup");
    await first.getByRole("button", { name: "Skip for now" }).click();
    await first.getByRole("button", { name: "Log out fast-setup" }).waitFor();
  } finally {
    release();
  }
  await expect
    .poll(async () => (await (await first.request.get("/api/rules")).json()).rules)
    .toMatchObject([{ name: "Hide YouTube Shorts", enabled: true }]);
}, 20000);

it("updates the open reader when its setup filter finishes late", async () => {
  const page = await host.guest();
  const release = await delayRules(page, "POST");
  const save = page.waitForRequest(isRuleSave);
  const feedUrl = "https://journal.test/feed";
  await host.database.feeds.previewSubscription(1, feedUrl, async () => ({
    httpStatus: 200,
    etag: null,
    title: "Mixed reading",
    siteUrl: "https://journal.test",
    articles: backlogArticles("Journal", [
      {
        title: "Clip",
        url: "https://www.youtube.com/shorts/Clip",
        media: {
          provider: "youtube",
          type: "short",
          embedUrl: "https://www.youtube.com/embed/Clip",
          thumbnailUrl: "https://journal.test/clip.jpg",
          viewCount: null,
        },
      },
      { title: "Ordinary article" },
    ]),
  }));
  host.database.feeds.createFeed(1, { feedUrl });
  const clip = page.getByRole("button", { name: "Open Clip", exact: true });
  const regular = page.getByRole("button", { name: "Open Ordinary article", exact: true });
  try {
    await register(page, "setup-delay");
    await save;
    await page.getByRole("button", { name: "Start reading" }).click();
    await regular.waitFor();
    await clip.waitFor();
  } finally {
    release();
  }
  expect((await (await save).response())?.ok()).toBe(true);
  await expect.poll(() => clip.count()).toBe(0);
  expect(await regular.isVisible()).toBe(true);
}, 20000);
