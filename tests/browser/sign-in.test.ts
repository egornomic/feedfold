import type { BrowserContextOptions, Locator, Page, Route } from "playwright-core";
import { it } from "vitest";
import type { BootstrapData } from "../../src/shared/types.js";
import { completeFeedRefresh, refreshYouTube } from "../helpers/feeds.js";
import { enableVirtualPasskeys } from "../helpers/passkeys.js";
import { openBrowserContext } from "./diagnostics.js";
import { register } from "./hosted-reader.js";
import { getReader } from "./reader-browser-fixture.js";

async function openVisitor(options: BrowserContextOptions = {}) {
  const { origin } = getReader();
  const visitor = await openBrowserContext({ baseURL: origin, ...options });
  const page = await visitor.newPage();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  return { page, visitor, button };
}

async function expectVisible(control: Locator) {
  const { expect } = getReader();
  await expect.poll(() => control.isVisible(), { timeout: 3000 }).toBe(true);
}

async function clickCoverButton(page: Page, name: string) {
  const control = page.getByRole("button", { name, exact: true });
  await expectVisible(control);
  await control.click();
}

function sceneFrame(page: Page) {
  return page
    .locator("canvas.scene-art")
    .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
}

it("waits for sound opt-in and lets a visitor retry after losing the connection", async () => {
  const { expect } = getReader();
  const { page, visitor } = await openVisitor();
  const recordings = new Set<string>();
  page.on("response", (response) => {
    if (response.headers()["content-type"]?.startsWith("audio/")) {
      recordings.add(response.url());
    }
  });
  await page.goto("/");
  const listen = page.getByRole("button", { name: "Listen to the rain" });
  await expectVisible(listen);
  await page.keyboard.type("1234567");
  expect(recordings.size).toBe(0);

  await visitor.setOffline(true);
  await listen.click();
  await expectVisible(listen);
  await visitor.setOffline(false);
  await page.keyboard.press("m");
  // One rain loop and the seven panels also supply both bird melodies.
  await expect.poll(() => recordings.size).toBe(8);
  await clickCoverButton(page, "Mute sound");
  await expectVisible(listen);
});

it.each(["hover", "drag"])("releases a headline on %s when P opens the poster", async (gesture) => {
  const { expect } = getReader();
  const { page } = await openVisitor({
    viewport: { width: 1024, height: 760 },
    reducedMotion: "reduce",
  });
  await page.goto("/");
  await expectVisible(page.locator(".scene-art"));
  await page.mouse.move(4, 205);
  if (gesture === "drag") await page.mouse.down();
  const preview = page.locator(".story-preview");
  await expectVisible(preview);
  await page.keyboard.press("p");
  const back = page.getByRole("button", { name: "Show the landing page" });
  await expectVisible(back);
  expect(await preview.isVisible()).toBe(false);
  if (gesture === "drag") await page.mouse.up();
  expect(await back.isVisible()).toBe(true);
  await back.click();
  await expectVisible(page.getByRole("link", { name: "Try the demo" }));
  expect(await page.getByRole("article").count()).toBe(0);
});

it.each(["headline", "guide"])(
  "dismisses the %s when Forward returns to sign-in",
  async (source) => {
    const { expect } = getReader();
    const { page } = await openVisitor({
      viewport: { width: 1024, height: 760 },
      reducedMotion: "no-preference",
    });
    page.setDefaultTimeout(3000);
    await page.goto("/");
    await clickCoverButton(page, "Sign in");
    const username = page.getByLabel("Username");
    await username.waitFor();
    await page.goBack();
    const cover = page.getByRole("list", { name: "What feedfold does" });
    await expectVisible(cover);

    const guide = page.getByRole("dialog", { name: "Pocket guide" });
    const flight = page.locator(".scene-plane");
    if (source === "guide") {
      await page.keyboard.press("z");
      await guide.waitFor();
    } else {
      // Catch the first full headline falling beside the left edge of the umbrella.
      await page.locator(".scene-art").click({ position: { x: 4, y: 205 } });
      await flight.waitFor({ state: "attached" });
    }
    await page.goForward();
    await guide.waitFor({ state: "hidden" });
    await flight.waitFor({ state: "detached" });
    await username.fill("new-reader");
    expect(await username.inputValue()).toBe("new-reader");
    await page.goBack();
    await expectVisible(cover);
    expect(await page.getByRole("article").count()).toBe(0);
  },
);

it.each(["pointer", "keyboard"])(
  "opens sign-in by %s while the poster is rolling down",
  async (input) => {
    const { expect } = getReader();
    const { page } = await openVisitor({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(3000);
    await page.goto("/");
    const signIn = page.getByRole("main").getByRole("button", { name: "Sign in", exact: true });
    const button = await signIn.boundingBox();
    if (!button) throw new Error("The cover should offer sign-in");
    await clickCoverButton(page, "feedfold");
    if (input === "pointer") {
      // Use the visible button's position before the poster reaches it.
      await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    } else {
      await page.keyboard.press("Tab");
      const demo = page.getByRole("link", { name: "Try the demo" });
      expect(await demo.and(page.locator(":focus")).isVisible()).toBe(true);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
    }
    const account = page.getByRole("region", { name: "Sign in", exact: true });
    await expectVisible(account);
    await page.keyboard.press("Escape");
    await account.waitFor({ state: "hidden" });
    await signIn.waitFor();
    expect(new URL(page.url()).hash).toBe("");
  },
);

it("keeps reading while the poster loads and returns to the same article", async () => {
  const { expect } = getReader();
  const { page } = await openVisitor({ reducedMotion: "no-preference" });
  page.setDefaultTimeout(3000);
  await page.goto("/");
  await expectVisible(page.getByRole("button", { name: "Open the reader’s blue newspaper" }));
  await page.keyboard.press("j");
  const article = page.getByRole("article");
  const heading = article.getByRole("heading");
  const title = await heading.textContent();
  const image = Promise.withResolvers<Route>();
  await page.route("**/blue*.webp*", (route) => image.resolve(route));
  await page.keyboard.press("p");
  const request = await image.promise;
  expect(await article.isVisible()).toBe(true);
  await request.continue();
  await article.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await article.waitFor();
  expect(await heading.textContent()).toBe(title);
});

it("shows a failed sign-in and signs in after a retry", async () => {
  const { expect } = getReader();
  const { page } = await openVisitor();
  page.setDefaultTimeout(3000);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const account = page.getByRole("region", { name: "Sign in", exact: true });
  await account.getByRole("textbox", { name: "Username", exact: true }).fill("virtual-reader");
  await account.locator("#auth-password").fill("not-the-password");
  await account.getByRole("button", { name: "Sign in", exact: true }).click();
  await account.getByRole("alert").waitFor();

  expect(await account.getByRole("button", { name: "Sign in", exact: true }).isEnabled()).toBe(
    true,
  );
  await account.locator("#auth-password").fill("reader-password");
  await account.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.locator(".reader-toolbar").waitFor();
});

it("discards a draft after session expiry and restores the sidebar preference on sign-in", async () => {
  const { expect } = getReader();
  const { page, visitor, button } = await openVisitor();
  page.setDefaultTimeout(5000);
  const credentials = { username: "virtual-reader", password: "reader-password" };
  await visitor.request.post("/api/auth/login", { data: credentials });
  await page.goto("/feeds");
  await button("Hide sidebar").click();
  await page.getByRole("tab", { name: /Folders/ }).click();
  await button("Add folder").click();
  const draft = page.getByLabel("Folder name");
  await draft.fill("Private draft");
  await visitor.clearCookies();
  const rejected = page.waitForResponse("**/api/folders");
  await button("Create folder").click();
  expect((await rejected).status()).toBe(401);

  await page.getByLabel("Username").fill(credentials.username);
  expect(await draft.isVisible()).toBe(false);
  await page.getByLabel("Password", { exact: true }).fill(credentials.password);
  await button("Sign in").click();
  await button("Show sidebar").waitFor();
  expect(await page.getByRole("dialog").isVisible()).toBe(false);
  await page.getByRole("tab", { name: /Folders/ }).click();
  expect(await page.getByText("Private draft").isVisible()).toBe(false);
  await button("Add folder").click();
  expect(await draft.inputValue()).toBe("");
});

it("keeps a reader link and username when switching account forms, but clears the password", async () => {
  const { expect, origin } = getReader();
  const { page, button } = await openVisitor();
  page.setDefaultTimeout(5000);
  const saved = "/articles/saved?q=backlog";
  await page.goto(saved);
  const username = page.getByLabel("Username");
  const password = page.getByLabel("Password", { exact: true });
  await username.fill("virtual-reader");
  await password.fill("draft");
  await button("Create account").click();
  expect(new URL(page.url()).pathname).toBe("/join");
  expect(await username.inputValue()).toBe("virtual-reader");
  expect(await password.inputValue()).toBe("");
  await page.reload();
  await button("Sign in").click();
  await username.fill("virtual-reader");
  await password.fill("reader-password");
  await password.press("Enter");
  await page.locator(".reader-toolbar").waitFor();
  expect(page.url()).toBe(new URL(saved, origin).href);
});

it("explains invalid usernames and accepts a pasted name with surrounding spaces", async () => {
  const { expect } = getReader();
  const { page, button } = await openVisitor();
  await page.goto("/join");
  const name = page.getByLabel("Username");
  await name.fill("reader@example.test");
  await page.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
  await button("Create account").click();
  expect(await name.evaluate((field: HTMLInputElement) => field.validationMessage)).toMatch(
    /letters.*digits.*underscores/i,
  );
  await name.fill("  Weekly.Reader_7  ");
  await button("Create account").click();
  await button("Skip for now").waitFor();
});

it("supports phone signup and setup with a passkey, then opens the reader directly on the next sign-in", async () => {
  const { expect, origin } = getReader();
  const { page, visitor, button } = await openVisitor({
    baseURL: origin.replace("127.0.0.1", "localhost"),
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "no-preference",
  });
  page.setDefaultTimeout(5000);
  await enableVirtualPasskeys(page);
  await page.goto("/");
  const reader = page.locator(".scene-reader");
  await expectVisible(reader);
  const position = await reader.boundingBox();
  async function expectContinuousScene() {
    expect(await reader.boundingBox()).toEqual(position);
    const before = await sceneFrame(page);
    await expect.poll(async () => (await sceneFrame(page)) !== before).toBe(true);
  }
  await button("Sign in").tap();
  await button("Create account").waitFor();
  expect(new URL(page.url()).pathname).toBe("/login");
  await expectContinuousScene();
  await page.goBack();
  await page.getByRole("link", { name: "Try the demo" }).waitFor();
  await page.goForward();
  await button("Create account").tap();
  await page.getByLabel("Username").pressSequentially("paper-reader");
  await expectContinuousScene();
  await button("Create account with a passkey").tap();
  await button("YouTube channel").tap();
  expect(new URL(page.url()).pathname).toBe("/onboarding");
  await expectContinuousScene();
  expect(await button("Pause motion").isVisible()).toBe(true);
  await button("Pause motion").tap();
  const stopped = await sceneFrame(page);
  await button("Telegram channel").tap();
  await page.getByLabel("Telegram @handle or URL").waitFor();
  expect((await sceneFrame(page)) === stopped).toBe(true);
  await button("Resume motion").tap();
  await button("YouTube channel").tap();
  await expectContinuousScene();
  await visitor.clearCookies();
  await page.reload();
  await button("Sign in with a passkey").tap();
  await page.getByLabel("YouTube @handle or URL").waitFor();
  await page.goto("/settings/feeds?youtube=cancelled");
  await page.getByText("YouTube connection cancelled.").waitFor();
  await page.getByLabel("YouTube @handle or URL").waitFor();
  expect(new URL(page.url()).pathname).toBe("/onboarding");
  await button("Skip for now").tap();
  await page.locator(".reader-toolbar").waitFor();
  await visitor.clearCookies();
  await page.goto("/login");
  await button("Sign in with a passkey").tap();
  await page.locator(".reader-toolbar").waitFor();
  const session = await visitor.request.get("/api/auth/session");
  expect((await session.json()).user.username).toBe("paper-reader");
}, 30_000);

it("saves suggestions from each selected source and resumes setup after a reload", async () => {
  const { database, expect } = getReader();
  const { onboardingSources } = await import(
    "../../src/client/features/onboarding/onboarding-sources.js"
  );
  const { page, visitor, button } = await openVisitor();
  // Give the server a current snapshot so subscribing never depends on a live publisher.
  for (const { suggestions } of Object.values(onboardingSources)) {
    for (const { title, siteUrl, feedUrl } of suggestions) {
      const feed = database.feeds.createFeed(1, { title, siteUrl, feedUrl });
      completeFeedRefresh(database, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: { title, siteUrl, articles: [] },
      });
    }
  }
  await register(page, "mixed-reader");
  const website = page.getByRole("textbox", { name: "Website or feed URL" });
  await website.fill("example.com");
  await button("Add Dynomight").click();
  await button("YouTube channel").click();
  const shorts = page.getByRole("switch", { name: "Include Shorts" });
  expect(await shorts.isChecked()).toBe(false);
  await shorts.press("Space");
  await button("Add Colin Furze").click();
  await expect.poll(() => shorts.isChecked()).toBe(false);
  await button("Telegram channel").click();
  await button("Add Circuitry Passion").click();
  await button("X profile").click();
  const replies = page.getByRole("switch", { name: "Include replies to other accounts" });
  const retweets = page.getByRole("switch", { name: "Include retweets without commentary" });
  expect(await replies.isChecked()).toBe(false);
  expect(await retweets.isChecked()).toBe(false);
  await replies.press("Space");
  await button("Add Naval Ravikant").press("Enter");
  await button("4 feeds added").waitFor();
  await expect.poll(() => button("Remove Naval Ravikant").isEnabled()).toBe(true);
  expect(await replies.isChecked()).toBe(false);
  const initial = (await (await visitor.request.get("/api/bootstrap")).json()) as BootstrapData;
  expect(initial.feeds.find((feed) => feed.title === "Colin Furze")?.includeShorts).toBe(true);
  expect(initial.feeds.find((feed) => feed.feedUrl === "https://x.com/naval/rss")?.xPosts).toEqual({
    includeReplies: true,
    includeRetweets: false,
  });
  await page.keyboard.press("Enter");
  await button("3 feeds added").waitFor();
  await retweets.click();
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
  expect(data.feeds.find((feed) => feed.feedUrl === "https://x.com/naval/rss")?.xPosts).toEqual({
    includeReplies: false,
    includeRetweets: true,
  });
  expect(data.folders.find((folder) => folder.id === imported?.folderId)?.name).toBe("Reading");
}, 30_000);

it("previews regular videos first and saves the Shorts choice for one channel", async () => {
  const { database, expect, holdResponse } = getReader();
  const { page, visitor, button } = await openVisitor({ reducedMotion: "reduce" });
  const feedUrl = "https://www.youtube.com/feeds/videos.xml?channel_id=UCexample";
  const title = "Workshop";
  const feed = database.feeds.createFeed(1, { title, feedUrl });
  refreshYouTube(database, feed, "shorts/Clip", "watch?v=Tutorial", "shorts/Outtake");
  await register(page, "channel-reader");
  await button("Skip for now").click();
  await button("Add subscription or folder").click();
  const status = page.waitForResponse("**/api/youtube");
  await page.getByRole("menuitem", { name: "YouTube channel" }).click();
  const address = page.getByRole("textbox", { name: "YouTube channel handle or URL" });
  await status;
  await address.fill(feedUrl);
  expect(await button("Connect YouTube").isVisible()).toBe(false);
  await button("Preview channel").click();
  const shorts = page.getByRole("switch", { name: "Include Shorts" });
  expect(await shorts.isChecked()).toBe(false);
  const videos = page.getByRole("listitem").getByRole("link");
  expect(await videos.allTextContents()).toEqual(["Tutorial"]);
  await shorts.press("Space");
  expect(await videos.allTextContents()).toEqual(["Clip", "Tutorial", "Outtake"]);
  await button("Add YouTube feed").click();
  await button("Manage Workshop").click();
  await page.getByRole("menuitem", { name: "Feed settings" }).click();
  await expect.poll(() => shorts.isEnabled()).toBe(true);
  expect(await shorts.isChecked()).toBe(true);
  const saving = holdResponse(/^\/api\/feeds\/\d+$/);
  await shorts.press("Space");
  expect(await saving.ready).toBe(200);
  await expect.poll(() => shorts.isDisabled()).toBe(true);
  expect(await shorts.isChecked()).toBe(false);
  saving.release();
  await expect.poll(() => shorts.isEnabled()).toBe(true);
  const data = (await (await visitor.request.get("/api/bootstrap")).json()) as BootstrapData;
  expect(data.feeds[0]).toMatchObject({ includeShorts: false, totalCount: 3 });
}, 20_000);

it("previews an X thread once and saves the chosen posts for this subscription", async () => {
  const { database, expect } = getReader();
  const { page, visitor, button } = await openVisitor({ reducedMotion: "reduce" });
  const siteUrl = "https://x.com/updates";
  const title = "Updates";
  const feed = database.feeds.createFeed(1, { title, siteUrl, feedUrl: `${siteUrl}/rss` });
  const kinds = ["post", "self-reply", "reply", "repost"] as const;
  completeFeedRefresh(database, feed.id, {
    httpStatus: 200,
    etag: null,
    parsed: {
      title,
      siteUrl,
      articles: kinds.map((kind, i) => ({
        title: "",
        url: `${siteUrl}/status/${i + 1}`,
        author: "@updates",
        publishedAt: new Date(Date.UTC(2026, 11, 1, i)).toISOString(),
        summary: `Update ${i + 1}`,
        imageUrl: null,
        externalId: String(i + 1),
        xPostKind: kind,
        xThreadId: i < 2 ? "1" : null,
        feedContentHtml: null,
      })),
    },
  });
  await register(page, "updates-reader");
  await button("Skip for now").click();
  await button("Add subscription or folder").click();
  await page.getByRole("menuitem", { name: "X profile" }).click();
  const address = page.getByRole("textbox", { name: "X profile handle or URL" });
  await address.fill("https://nitter.netbub.com/updates/with_replies/rss");
  await button("Preview profile").click();
  await expectVisible(button("Edit address"));
  await button("Edit address").click();
  expect(await address.inputValue()).toBe(siteUrl);
  await address.fill("@updates");
  await button("Preview profile").click();
  const replies = page.getByRole("switch", { name: "Include replies to other accounts" });
  const retweets = page.getByRole("switch", { name: "Include retweets without commentary" });
  await page.getByText("2 matching posts").waitFor();
  expect(await replies.isChecked()).toBe(false);
  expect(await retweets.isChecked()).toBe(false);
  const links = page.getByRole("link", { name: /^Update / });
  expect(await links.allTextContents()).toEqual(["Update 1"]);
  await retweets.press("Space");
  await page.getByText("3 matching posts").waitFor();
  expect(await links.allTextContents()).toEqual(["Update 4", "Update 1"]);
  await button("Add X feed").click();
  await button("Manage Updates").click();
  await page.getByRole("menuitem", { name: "Feed settings" }).click();
  expect(await retweets.isChecked()).toBe(true);
  expect(await replies.isChecked()).toBe(false);
  await replies.press("Space");
  await expect.poll(() => replies.isChecked()).toBe(true);
  expect(await replies.evaluate((node) => node === document.activeElement)).toBe(true);
  const data = (await (await visitor.request.get("/api/bootstrap")).json()) as BootstrapData;
  expect(data.feeds[0]).toMatchObject({
    totalCount: 3,
    xPosts: { includeReplies: true, includeRetweets: true },
  });

  await page.goto(`/feeds/add/${encodeURIComponent("https://xcopy.uk/updates/rss")}`);
  await page.getByText("4 matching posts").waitFor();
  await page.getByText("You already follow this source as Updates.").waitFor();
  expect(await button("Already added").isDisabled()).toBe(true);
}, 20_000);

it.each(["Skip for now", "Escape"])(
  "lets a new reader skip all sources with %s and stay in the reader",
  async (action) => {
    const { expect } = getReader();
    const { page, visitor } = await openVisitor();
    await register(page, action === "Escape" ? "keyboard-reader" : "skip-reader");
    await page.getByRole("button", { name: "X profile" }).click();
    if (action === "Escape") {
      await page.keyboard.press("Escape");
    } else {
      // Click without waiting for navigation, then interrupt the first frame.
      const skip = await page.getByRole("button", { name: action }).boundingBox();
      if (!skip) throw new Error("The reader should be able to skip setup");
      await page.mouse.click(skip.x + skip.width / 2, skip.y + skip.height / 2);
      await page.keyboard.press("Tab");
    }
    await page.locator(".reader-toolbar").waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "Add your first feed" }).waitFor();
    const data = (await (await visitor.request.get("/api/bootstrap")).json()) as BootstrapData;
    expect(data.feeds).toEqual([]);
  },
  30_000,
);

it("keeps a visitor's manual pause when the system motion preference changes", async () => {
  const { expect } = getReader();
  const { page, button } = await openVisitor({ reducedMotion: "no-preference" });
  async function preference(value: "reduce" | "no-preference") {
    await page.emulateMedia({ reducedMotion: value });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  }
  await page.goto("/");
  await clickCoverButton(page, "Pause motion");
  await preference("reduce");
  await preference("no-preference");
  expect(await button("Resume motion").isVisible()).toBe(true);
  await button("Resume motion").click();
  await preference("reduce");
  await button("Resume motion").waitFor();
  await preference("no-preference");
  await button("Pause motion").waitFor();

  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("Space");
  await button("Resume motion").waitFor();
  await preference("reduce");
  await preference("no-preference");
  expect(await button("Resume motion").isVisible()).toBe(true);

  await preference("reduce");
  await page.reload();
  await button("Resume motion").click();
  expect(await button("Pause motion").isVisible()).toBe(true);
  await preference("no-preference");
  await preference("reduce");
  await button("Resume motion").waitFor();
  const paused = await sceneFrame(page);
  await button("Sign in").click();
  await button("Create account").waitFor();
  expect((await sceneFrame(page)) === paused).toBe(true);
  await preference("no-preference");
  expect(await button("Pause motion").isVisible()).toBe(true);
  await button("Pause motion").click();
  const stopped = await sceneFrame(page);
  await page.getByLabel("Username").fill("draft-reader");
  await button("Create account").click();
  await page.getByRole("heading", { name: "Create account" }).waitFor();
  expect(await button("Resume motion").count()).toBe(1);
  expect(await page.getByLabel("Username").inputValue()).toBe("draft-reader");
  expect((await sceneFrame(page)) === stopped).toBe(true);
  await button("Resume motion").click();
  await expect.poll(async () => (await sceneFrame(page)) !== stopped).toBe(true);
  await button("Back to landing page").click();
  await page.getByRole("link", { name: "Try the demo" }).waitFor();
  expect(await button("Pause motion").count()).toBe(1);
});

it("follows a phone swipe while keeping paper controls steady and cancels an unfinished turn", async () => {
  const { expect } = getReader();
  const { page, visitor } = await openVisitor({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "no-preference",
  });
  await page.goto("/");
  await clickCoverButton(page, "Open the reader’s blue newspaper");
  const title = page.getByRole("article").getByRole("heading");
  const sheet = page.locator(".newspaper-sheet");
  const next = page.getByRole("button", { name: "Next article", exact: true });
  const initialTitle = await title.textContent();
  const control = await next.boundingBox();
  const bounds = await sheet.boundingBox();
  if (!bounds || !control) throw new Error("The newspaper should be visible");
  const y = bounds.y + bounds.height / 2;
  const session = await visitor.newCDPSession(page);
  async function touch(
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    x = 0,
    timestamp = Date.now() / 1000,
  ) {
    await session.send("Input.dispatchTouchEvent", {
      type,
      timestamp,
      touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y, id: 1 }],
    });
  }
  async function offset() {
    return sheet.evaluate(
      (element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m41,
    );
  }
  await touch("touchStart", 260);
  await touch("touchMove", 230);
  await touch("touchMove", 155);
  expect(await offset()).toBeLessThan(-5);
  expect(await title.textContent()).toBe(initialTitle);
  expect(await next.boundingBox()).toEqual(control);
  await touch("touchCancel");
  await expect.poll(offset).toBe(0);
  expect(await title.textContent()).toBe(initialTitle);

  await touch("touchStart", 260);
  await touch("touchMove", 220);
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: 220, y, id: 1 },
      { x: 280, y: y + 30, id: 2 },
    ],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [{ x: 280, y: y + 30, id: 2 }],
  });
  await touch("touchMove", 145);
  await touch("touchEnd");
  await expect.poll(() => title.textContent()).not.toBe(initialTitle);
  await expect.poll(offset).toBe(0);
  expect(await next.boundingBox()).toEqual(control);
  const afterTurn = await title.textContent();

  await touch("touchStart", 260);
  await touch("touchMove", 215);
  expect(await offset()).toBeLessThan(-5);
  await page.keyboard.press("j");
  const afterKeyboard = await title.textContent();
  expect(afterKeyboard).not.toBe(afterTurn);
  expect(await offset()).toBe(0);
  await touch("touchEnd");
  expect(await title.textContent()).toBe(afterKeyboard);

  // Only a new tap outside the preview should close it.
  await touch("touchStart", 260);
  await touch("touchMove", 170);
  await page.keyboard.press("z");
  const preview = page.getByRole("dialog", { name: "Pocket guide" });
  await preview.waitFor();
  await touch("touchEnd");
  expect(await preview.isVisible()).toBe(true);
  await page.touchscreen.tap(4, 4);
  await preview.waitFor({ state: "hidden", timeout: 2000 });
  expect(await title.textContent()).toBe(afterKeyboard);

  await page.getByRole("button", { name: "Pause motion", exact: true }).click();
  await touch("touchStart", 260);
  await touch("touchMove", 215);
  await touch("touchMove", 145);
  expect(await offset()).toBe(0);
  await touch("touchEnd");
  await expect.poll(() => title.textContent()).not.toBe(afterKeyboard);
  expect(await next.boundingBox()).toEqual(control);
  await page.getByRole("button", { name: "Resume motion", exact: true }).click();
  const firstUnread = await title.textContent();
  let timestamp = Date.now();
  async function swipe(points: [number, number][]) {
    const start = timestamp;
    for (const [index, [time, x]] of points.entries()) {
      const ending = index === points.length - 1;
      await touch(
        index === 0 ? "touchStart" : ending ? "touchEnd" : "touchMove",
        x,
        (start + time) / 1000,
      );
      timestamp = start + time + 100;
    }
  }
  // Controlled input times let the same short flick follow either a pause or immediate contact.
  await swipe([
    [0, 260],
    [460, 239],
    [480, 214],
    [495, 214],
  ]);
  await expect.poll(() => title.textContent()).not.toBe(firstUnread);
  const afterFlick = await title.textContent();
  expect(await next.boundingBox()).toEqual(control);
  await swipe([
    [0, 200],
    [460, 221],
    [480, 246],
    [495, 246],
  ]);
  await expect.poll(() => title.textContent()).toBe(firstUnread);
  await swipe([
    [0, 260],
    [10, 239],
    [30, 214],
    [430, 214],
  ]);
  expect(await title.textContent()).toBe(firstUnread);
  await swipe([
    [0, 260],
    [100, 160],
    [120, 200],
    [140, 240],
    [145, 240],
  ]);
  expect(await title.textContent()).toBe(firstUnread);
  await swipe([
    [0, 260],
    [10, 239],
    [30, 214],
    [35, 214],
  ]);
  await expect.poll(() => title.textContent()).toBe(afterFlick);
  expect(await next.boundingBox()).toEqual(control);
});
