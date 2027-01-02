import type { Page, Request } from "playwright-core";
import { it } from "vitest";
import { backlogArticles, subscribeToFeed } from "../helpers/reader-backlog.js";
import { openTestReader, register } from "./hosted-reader.js";

it("explains invalid usernames and accepts a pasted name with surrounding spaces", async ({
  expect,
}) => {
  const host = await openTestReader();
  const page = await host.guest();
  await page.goto("/join");
  const name = page.getByLabel("Username");
  const create = page.getByRole("button", { name: "Create account", exact: true });
  await name.fill("reader@example.test");
  await page.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
  await create.click();
  expect(await name.evaluate((field: HTMLInputElement) => field.validationMessage)).toMatch(
    /letters.*digits.*underscores/i,
  );
  await name.fill("  Weekly.Reader_7  ");
  await create.click();
  await page.getByRole("button", { name: "Skip for now" }).waitFor();
});

it.for(["cookie removal", "an account switch"])(
  "returns to sign-in when setup loses the session after %s in another tab",
  { timeout: 20000 },
  async (change, { expect }) => {
    const host = await openTestReader();
    const page = await host.guest();
    const setup = page.waitForResponse(
      (response) => response.url().endsWith("/api/rules") && response.request().method() === "POST",
    );
    await register(page, "setup-reader");
    expect((await setup).ok()).toBe(true);
    await expect
      .poll(() => page.getByRole("button", { name: "Import OPML" }).isEnabled())
      .toBe(true);
    await page.getByRole("button", { name: "YouTube channel" }).focus();
    if (change === "cookie removal") {
      await page.context().clearCookies();
      expect((await page.request.get("/api/auth/session")).status()).toBe(401);
    } else {
      const session = await page.request.post("/api/auth/register", {
        data: { username: "another-reader", password: "reader-password" },
      });
      expect(session.status()).toBe(201);
    }
    const signIn = page.getByRole("heading", { name: "Sign in", exact: true });
    // A background refresh can detect the expired session before the next action.
    if (!(await signIn.isVisible())) await page.keyboard.press("Enter");
    await signIn.waitFor();
    expect(await page.getByRole("button", { name: "Skip for now" }).isVisible()).toBe(false);
    await page.getByRole("button", { name: "Back to landing page" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Try the demo" }).waitFor();
    expect(new URL(page.url()).pathname).toBe("/");
  },
);

it("keeps each X profile's post choices with its own address during setup", async ({ expect }) => {
  const host = await openTestReader();
  const page = await host.guest();
  await register(page, "drafts");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const website = page.getByRole("textbox", { name: "Website or feed URL" });
  const replies = page.getByRole("switch", { name: "Include replies to other accounts" });
  const retweets = page.getByRole("switch", { name: "Include retweets without commentary" });
  await website.fill("https://x.com/museum");
  await replies.click();
  await button("X profile").click();
  await page.getByLabel("X @handle or URL").fill("@gallery");
  expect(await replies.isChecked()).toBe(false);
  await retweets.click();
  await button("Website or feed").click();
  expect(await website.inputValue()).toBe("https://x.com/museum");
  expect(await replies.isChecked()).toBe(true);
  expect(await retweets.isChecked()).toBe(false);
}, 20000);

it("keeps drafts and saves the chosen Shorts setting after adding a suggested website", async ({
  expect,
}) => {
  const host = await openTestReader();
  await (await host.readerContext("subscriber")).close();
  const channel = "https://www.youtube.com/feeds/videos.xml?channel_id=UCmuseum";
  for (const [feedUrl, title] of [
    ["https://dynomight.net/feed.xml", "Dynomight"],
    [channel, "Museum"],
  ] as const) {
    await subscribeToFeed(host.database, feedUrl, {
      title,
      siteUrl: null,
      articles: backlogArticles(title, [{}]),
    });
  }
  const page = await host.guest();
  await register(page, "channel-setup");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("YouTube channel").click();
  const address = page.getByLabel("YouTube @handle or URL");
  await address.fill(channel);
  const shorts = page.getByRole("switch", { name: "Include Shorts" });
  await shorts.click();
  await button("Website or feed").click();
  const profile = page.getByRole("textbox", { name: "Website or feed URL" });
  await profile.fill("https://x.com/museum");
  const replies = page.getByRole("switch", { name: "Include replies to other accounts" });
  await replies.click();
  await button("Add Dynomight").click();
  await button("1 feed added").waitFor();
  expect(await profile.inputValue()).toBe("https://x.com/museum");
  expect(await replies.isChecked()).toBe(true);
  await button("YouTube channel").click();
  expect(await address.inputValue()).toBe(channel);
  expect(await shorts.isChecked()).toBe(true);
  await button("Add").click();
  await button("2 feeds added").waitFor();
  const { feeds } = await (await page.request.get("/api/bootstrap")).json();
  expect(feeds).toContainEqual(expect.objectContaining({ feedUrl: channel, includeShorts: true }));
  expect(await shorts.isChecked()).toBe(false);
}, 20000);

it("lets a reader retry a failed Shorts rule in setup without adding it twice", async ({
  expect,
}) => {
  const host = await openTestReader();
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

it("keeps a single Shorts filter when two tabs finish setting up the same account", async ({
  expect,
}) => {
  const host = await openTestReader();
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

it("hides Shorts even when the reader skips setup before the filter list loads", async ({
  expect,
}) => {
  const host = await openTestReader();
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

it("updates the open reader when its setup filter finishes late", async ({ expect }) => {
  const host = await openTestReader();
  const page = await host.guest();
  const release = await delayRules(page, "POST");
  const save = page.waitForRequest(isRuleSave);
  const feedUrl = "https://journal.test/feed";
  await subscribeToFeed(host.database, feedUrl, {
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
  });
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
