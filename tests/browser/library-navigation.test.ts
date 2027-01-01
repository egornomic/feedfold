import type { Page } from "playwright-core";
import { expect, it, type TestContext } from "vitest";
import { addJournal, backlogArticles, subscribeToFeed } from "../helpers/reader-backlog.js";
import { openTestReader } from "./hosted-reader.js";

async function openLibrary() {
  const host = await openTestReader();
  const page = await host.reader("navigator");
  const folder = host.database.folders.createFolder(1, { name: "Journals" });
  const feed = await addJournal(host.database, "https://journal.test", folder.id);
  const {
    articles: [story],
  } = await (await page.request.get("/api/articles?state=all&search=spring")).json();
  return { page, feed, story, folder, host };
}

async function requestUnsubscribe(page: Page, title: string) {
  await page
    .getByRole("complementary", { name: "Primary navigation" })
    .getByTitle(title, { exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Unsubscribe from feed" }).click();
}

it("shows the top of the selected tab after scrolling through a long subscription list", async () => {
  const { host, page } = await openLibrary();
  await page.setViewportSize({ width: 390, height: 568 });
  for (let index = 0; index < 12; index++) {
    const name = `Journal ${index}`;
    const folder = host.database.folders.createFolder(1, { name });
    host.database.feeds.createFeed(1, {
      title: name,
      folderId: folder.id,
      feedUrl: `https://journal.test/${index}.xml`,
    });
  }
  await page.goto("/feeds");
  const folders = page.getByRole("tab", { name: /^Folders/ });
  const search = page.getByRole("searchbox", { name: "Search feeds or folders" });
  await page.getByRole("tabpanel").getByRole("listitem").first().hover();
  await page.mouse.wheel(0, 1000);
  await expect.poll(async () => (await search.boundingBox())?.y).toBeLessThan(0);
  await folders.click();
  const heading = page.getByRole("heading", { name: "Folder structure" });
  expect((await heading.boundingBox())?.y).toBeGreaterThan(0);
  await page.getByRole("tabpanel").getByRole("group").last().scrollIntoViewIfNeeded();
  await folders.press("ArrowLeft");
  await search.waitFor();
  expect((await search.boundingBox())?.y).toBeGreaterThan(0);
});

async function openLongSubscriptionList() {
  const { host, page, folder } = await openLibrary();
  await page.setViewportSize({ width: 1280, height: 720 });
  for (let index = 100; index < 200; index++) {
    host.database.feeds.createFeed(1, {
      title: `Publication ${index}`,
      folderId: folder.id,
      feedUrl: `https://news.test/${index}.xml`,
    });
  }
  await page.goto("/feeds");
  const list = page.getByRole("list", { name: "Subscriptions" });
  await list.getByRole("listitem").first().waitFor();
  return { page, list };
}

it("edits a feed outside the first screen and shows its new position when the filter is cleared", async () => {
  const { page, list } = await openLongSubscriptionList();
  const search = page.getByRole("searchbox", { name: "Search feeds or folders" });
  await page.getByRole("tab", { name: /^Folders/ }).click();
  await page.getByRole("tabpanel").getByRole("button", { name: "Expand Journals" }).click();
  await page.keyboard.press("Control+f");
  await expect.poll(() => search.and(page.locator(":focus")).count()).toBe(1);
  await page.keyboard.type("Publication 199");
  expect(await search.inputValue()).toBe("Publication 199");
  await list.getByRole("button", { name: "Publication 199 actions" }).click();
  await page.getByRole("menuitem", { name: "Rename feed" }).click();
  const name = page.getByRole("textbox", { name: /^Feed name/ });
  await name.focus();
  await page.keyboard.press("Control+f");
  expect(await name.evaluate((node) => node === document.activeElement)).toBe(true);
  await name.fill("Arts weekly");
  await page.getByRole("button", { name: "Save name" }).click();
  await page.getByRole("heading", { name: "No matching feeds" }).waitFor();
  await page.getByRole("button", { name: "Reset view" }).press("Enter");
  await list
    .getByRole("listitem")
    .first()
    .getByRole("button", { name: "Arts weekly actions" })
    .waitFor();
  await page.keyboard.type("Publication 198");
  await list.getByRole("button", { name: "Publication 198 actions" }).waitFor();
  expect(await list.getByRole("listitem").count()).toBe(1);
});

it("keeps feed controls visible when tabbing back through a long subscription list", async () => {
  const { page, list } = await openLongSubscriptionList();
  await page.mouse.move(900, 600);
  await page.mouse.wheel(0, 10000);
  await list.getByRole("button", { name: "Publication 199 actions" }).focus();
  for (let step = 0; step < 38; step++) {
    await page.keyboard.press("Shift+Tab");
    const focused = list.locator(":focus");
    expect(
      await focused.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    ).toBe(true);
  }
});

it("keeps the selected settings tab and its form in view when text size changes", async () => {
  const { page } = await openLibrary();
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/settings");
  await page.getByRole("tab", { name: "Appearance" }).press("End");
  const account = page.getByRole("tab", { name: "Account", selected: true });
  await account.waitFor();
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  const accountVisible = () =>
    account.evaluate((el) => el.getBoundingClientRect().right <= innerWidth);
  await expect.poll(accountVisible).toBe(true);
  await account.press("Home");
  await page.getByRole("tab", { name: "Appearance", selected: true }).press("End");
  await account.waitFor();
  const panel = page.getByRole("tabpanel", { name: "Account" });
  const left = await page.getByRole("main").evaluate((el) => el.getBoundingClientRect().left);
  expect((await panel.boundingBox())?.x).toBeGreaterThanOrEqual(left);
  expect(await accountVisible()).toBe(true);
});

it("returns to the selected hidden feed after the final story and leaves Rules in one Back step", async () => {
  const { host, page, feed } = await openLibrary();
  await subscribeToFeed(host.database, "https://other.test/feed", {
    title: "Magazine",
    siteUrl: null,
    articles: [],
  });
  host.database.rules.createRule(1, {
    name: "Seasonal updates",
    action: "hide",
    conditionOperator: "and",
    conditions: [{ field: "title", pattern: "spring" }],
  });
  await page.goto("/articles/saved");
  await page.getByRole("button", { name: /^Rules/ }).click();
  const search = page.getByRole("searchbox", { name: "Search rules" });
  await search.fill("Seasonal");
  await page.getByRole("button", { name: "Hidden articles" }).click();
  const filter = page.getByRole("combobox", { name: "Filter by feed" });
  await filter.click();
  await page.getByRole("option", { name: feed.title, exact: true }).click();
  const hidden = `/rules/hidden?feed=${feed.id}`;
  await page.waitForURL(hidden);
  const story = page.getByRole("button", { name: "Open spring", exact: true });
  await story.click();
  await page.getByRole("button", { name: /^Next article/ }).click();
  await expect.poll(() => page.url().endsWith(hidden)).toBe(true);
  await story.waitFor();
  await page.getByRole("button", { name: "Back to rules" }).click();
  await page.getByRole("button", { name: "Hidden articles" }).waitFor();
  expect(await search.inputValue()).toBe("Seasonal");
  await search.fill("unmatched");
  await page.getByRole("button", { name: "Clear search" }).press("Enter");
  await page.keyboard.type("updates");
  expect(await search.inputValue()).toBe("updates");
  await page.goBack();
  expect(new URL(page.url()).pathname).toBe("/articles/saved");
});

it("returns to Saved when advancing past the final bookmark", async () => {
  const { host, page, story } = await openLibrary();
  host.database.articles.updateArticleState(1, story.id, { isSaved: true });
  await page.goto("/articles/saved");
  await page.getByRole("button", { name: "Open spring", exact: true }).click();
  await page.getByRole("button", { name: /^Next article/ }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/saved");
  await page.getByRole("button", { name: "Open spring", exact: true }).waitFor();
});

it("keeps a failed unsubscribe visible in the confirmation dialog until the reader retries", async ({
  expect,
}) => {
  const { page, feed } = await openLibrary();
  await page.goto(`/feeds/${feed.id}/all`);
  await requestUnsubscribe(page, feed.title);
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Unsubscribe from feed" });
  await confirm.waitFor();
  await page.context().setOffline(true);
  await confirm.click();
  await expect
    .poll(() => dialog.getByRole("alert").allTextContents())
    .toEqual([expect.stringContaining("Check your connection and try again")]);
  await page.context().setOffline(false);
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText(`Unsubscribed from ${feed.title}`, { exact: true }).waitFor();
  expect((await (await page.request.get("/api/bootstrap")).json()).feeds).toEqual([]);
});

it("keeps the open article when the reader unsubscribes from another feed", async ({ expect }) => {
  const { page, story, feed } = await openLibrary();
  const added = await page.request.post("/api/feeds", {
    data: {
      sourceKind: "published",
      feedUrl: "https://briefs.test/rss",
      title: "Daily brief",
      paused: true,
    },
  });
  expect(added.ok()).toBe(true);
  await page.goto(`/articles/${story.id}`);
  const article = page.getByRole("heading", { name: /spring/i });
  await article.waitFor();
  async function unsubscribe(title: string) {
    await requestUnsubscribe(page, title);
    await page.getByRole("dialog").getByRole("button", { name: "Unsubscribe from feed" }).click();
    await page.getByText(`Unsubscribed from ${title}`, { exact: true }).waitFor();
  }

  await unsubscribe("Daily brief");
  expect(new URL(page.url()).pathname).toBe(`/articles/${story.id}`);
  expect(await article.isVisible()).toBe(true);

  await unsubscribe(feed.title);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/all");
  await article.waitFor({ state: "hidden" });
});

it("returns to the same search across all subscriptions after deleting the open folder", async ({
  expect,
}) => {
  const { page, folder } = await openLibrary();
  await page.goto(`/folders/${folder.id}/all?q=spring`);
  await page.getByRole("heading", { name: "Journals", exact: true }).waitFor();
  await page.getByRole("button", { name: /^Journals/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete folder" }).click();
  await page.getByText("Deleted folder Journals", { exact: true }).waitFor();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/all");
  expect(new URL(page.url()).searchParams.get("q")).toBe("spring");
  await expect.poll(() => page.getByRole("button", { name: "Open spring" }).count()).toBe(1);
});

it("keeps the saved article in view when another device removes the selected feed", async ({
  expect,
}) => {
  const { page, feed, story } = await openLibrary();
  const saved = await page.request.patch(`/api/articles/${story.id}/state`, {
    data: { isSaved: true },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(`/feeds/${feed.id}/saved?q=spring`);
  const row = page.getByRole("button", { name: "Open spring" });
  await row.waitFor();
  const removed = await page.request.delete(`/api/feeds/${feed.id}`);
  expect(removed.ok()).toBe(true);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/saved");
  expect(new URL(page.url()).searchParams.get("q")).toBe("spring");
  await row.waitFor();
});

it("leaves a selected-text filter behind when Back exits the editor and Rules is opened separately", async () => {
  const { page, feed } = await openLibrary();
  await page.goto(`/feeds/${feed.id}/all`);
  await page.getByRole("button", { name: "Open spring" }).click();
  await page
    .getByText("Journal report for spring.", { exact: true })
    .dblclick({ position: { x: 12, y: 10 } });
  await page.getByRole("button", { name: "Filter articles", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Back to article" }).last().waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  await page.getByRole("button", { name: /^Rules/ }).click();
  await page
    .getByText("Filter articles or hide parts of them while you read.", { exact: true })
    .waitFor();
  expect(await dialog.isVisible()).toBe(false);
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel" }).waitFor();
  expect(await dialog.getByRole("button", { name: "Back to article" }).count()).toBe(0);
});

it("keeps arrow keys on Rules from opening and marking a previous article as read", async ({
  expect,
}) => {
  const { page, feed, story } = await openLibrary();
  await page.goto(`/feeds/${feed.id}/all?q=spring`);
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  await page.keyboard.press("g");
  await page.keyboard.press("r");
  await page.getByRole("button", { name: "Add rule" }).press("ArrowRight");
  expect(new URL(page.url()).pathname).toBe("/rules");
  const isRead = async () => {
    const response = await page.request.get(`/api/articles/${story.id}`);
    return (await response.json()).isRead;
  };
  expect(await isRead()).toBe(false);

  await page.keyboard.press("g");
  await page.keyboard.press("u");
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("heading", { name: /spring/i }).waitFor();
  expect(new URL(page.url()).pathname).toBe(`/articles/${story.id}`);
  await expect.poll(isRead).toBe(true);
});

it("protects the rule draft from page shortcuts while a dialog button has focus", async () => {
  const { page } = await openLibrary();
  await page.goto("/rules");
  await page.getByRole("button", { name: "Add rule" }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: "Rule name" });
  await name.fill("Hide event announcements");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await cancel.focus();
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  expect(new URL(page.url()).pathname).toBe("/rules");
  expect(await name.inputValue()).toBe("Hide event announcements");

  await cancel.click();
  await dialog.waitFor({ state: "detached" });
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await page.getByRole("heading", { name: "Manage feeds" }).waitFor();
});

it("cancels the bulk read confirmation when the reader leaves the feed before the count arrives", async () => {
  const { page, feed, host } = await openLibrary();
  host.database.connection.exec("UPDATE articles SET published_at='2025-11-02T09:00:00.000Z'");
  await page.goto(`/feeds/${feed.id}/all`);
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  const confirmations: string[] = [];
  page.on("dialog", async (dialog) => {
    confirmations.push(dialog.message());
    await dialog.accept();
  });
  const held = host.holdResponse("/api/articles/mark-read/preview");
  const count = page.waitForResponse("**/api/articles/mark-read/preview");
  await page.getByRole("button", { name: "Mark older articles as read", exact: true }).click();
  await page.getByRole("menuitem", { name: "Older than a day", exact: true }).click();
  expect(await held.ready).toBe(200);
  try {
    await page.getByRole("button", { name: /^Settings/ }).click();
    await page.getByRole("tab", { name: "Reading" }).waitFor();
  } finally {
    held.release();
  }
  expect(await (await count).json()).toMatchObject({ count: 3 });
  await page.getByRole("tab", { name: "Reading" }).click();
  expect(
    (await (await page.request.get("/api/articles?state=unread")).json()).articles,
  ).toHaveLength(3);
  expect(confirmations).toEqual([]);
}, 20000);

async function openLongQueue(expect: TestContext["expect"]) {
  const host = await openTestReader();
  const page = await host.reader("navigator");
  for (let index = 0; index < 11; index++) {
    const title = `Journal ${index}`;
    await subscribeToFeed(host.database, `https://journal.test/${index}.xml`, {
      title,
      siteUrl: null,
      articles: backlogArticles(
        title,
        Array.from({ length: 10 }, () => ({ feedContentHtml: "<p>Daily news.</p>" })),
      ),
    });
  }
  const { articles } = host.database.articles.listArticlePage(1, { state: "all", limit: 101 });
  const first = articles[0];
  const previous = articles[98];
  const last = articles[99];
  const following = articles[100];
  if (!first || !previous || !last || !following) throw new Error("Missing journal entries");
  const open = (title: string) => page.getByRole("button", { name: `Open ${title}`, exact: true });
  await page.goto("/articles/all");
  await open(first.title).waitFor();
  const scrollToEnd = async () => {
    await open(first.title).hover();
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, 100000);
          return open(previous.title).isVisible();
        },
        { timeout: 5000 },
      )
      .toBe(true);
  };
  return { host, page, open, previous, last, following, scrollToEnd };
}

it("keeps Next usable after opening the penultimate result while another page loads", async ({
  expect,
}) => {
  const { host, page, open, previous, last, scrollToEnd } = await openLongQueue(expect);
  const held = host.holdResponse(/\/api\/articles\?cursor=/);
  try {
    await scrollToEnd();
    expect(await held.ready).toBe(200);
    await open(previous.title).click();
    await page.getByRole("heading", { name: previous.title }).waitFor();
    const next = page.getByRole("button", { name: /^Next article/ });
    await expect.poll(() => next.isEnabled()).toBe(true);
    await next.click();
    await page.getByRole("heading", { name: last.title }).waitFor();
    await next.click();
    const pending = page.waitForResponse(/\/api\/articles\?cursor=/);
    held.release();
    const more = await (await pending).json();
    await page.getByRole("heading", { name: more.articles[0].title }).waitFor();
  } finally {
    held.release();
  }
}, 20000);

it("continues from the current article after other lists evict its reading order", async ({
  expect,
}) => {
  const { page, open, last, following, scrollToEnd } = await openLongQueue(expect);
  // Another device opens enough queues to displace this one.
  for (let n = 0; n < 20; n++) {
    const other = await page.request.get(`/api/articles?state=unread&limit=2&anchorId=${n + 1}`);
    expect(other.ok()).toBe(true);
  }
  const expired = page.waitForResponse((response) => response.status() === 410);
  await scrollToEnd();
  await open(last.title).click();
  await expired;
  const heading = (name: string) => page.getByRole("heading", { name });
  await heading(last.title).waitFor();
  await page.keyboard.press("j");
  await heading(following.title).waitFor();
  await page.keyboard.press("k");
  await heading(last.title).waitFor();
  expect(await page.getByText(/Could not load more articles/).count()).toBe(0);
});

it("resumes a search on reconnect without repeating its failed requests offline", async () => {
  const { page } = await openLibrary();
  await page.goto("/articles/all");
  const summer = page.getByRole("button", { name: "Open summer" });
  await summer.waitFor();
  let failures = 0;
  page.on("requestfailed", (request) => {
    if (new URL(request.url()).searchParams.get("search") === "spring") failures++;
  });

  await page.context().setOffline(true);
  try {
    await page.keyboard.press("Control+f");
    const search = page.getByRole("searchbox", { name: "Search articles" });
    await search.fill("spring");
    await search.press("Enter");
    await page.getByText("Could not load articles", { exact: true }).waitFor({ timeout: 15000 });
    expect(failures).toBe(1);
  } finally {
    await page.context().setOffline(false);
  }

  await page.getByRole("button", { name: "Open spring" }).waitFor();
  expect(await summer.isVisible()).toBe(false);
  expect(new URL(page.url()).searchParams.get("q")).toBe("spring");
}, 25000);

async function reopenJournalsThroughSettings(page: Page) {
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("tab", { name: "Appearance", exact: true }).waitFor();
  await page.getByRole("button", { name: /^Journals/ }).click();
}

it("loads the selected folder after leaving a missing article through Settings", async ({
  expect,
}) => {
  const { page } = await openLibrary();
  await page.goto("/articles/999999999");
  await page.getByRole("alert").waitFor();
  await reopenJournalsThroughSettings(page);
  await expect.poll(() => page.getByRole("button", { name: "Open spring" }).count()).toBe(1);
});

it("returns from a missing article link on a phone without downloading it again", async ({
  expect,
}) => {
  const { page } = await openLibrary();
  await page.setViewportSize({ width: 320, height: 568 });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/articles/999999999") requests.push(request.url());
  });
  await page.goto("/articles/999999999");
  const alert = page.getByRole("alert");
  await alert.getByText("Article was not found.").waitFor();
  const back = alert.getByRole("button", { name: "Back to articles" });
  expect(await back.isVisible()).toBe(true);
  await back.click();
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  expect(requests).toHaveLength(1);
});

it("removes a newly read article when returning to Unread through Settings", async ({ expect }) => {
  const { page, story, folder, host } = await openLibrary();
  await page.goto(`/folders/${folder.id}/unread`);
  const spring = page.getByRole("button", { name: "Open spring" });
  await spring.click();
  await page.getByRole("heading", { name: /spring/i }).waitFor();
  await expect.poll(() => host.database.articles.getArticle(1, story.id)?.isRead).toBe(true);
  await reopenJournalsThroughSettings(page);
  await page.getByRole("button", { name: "Open summer" }).waitFor();
  await expect.poll(() => spring.count()).toBe(0);
});

it("keeps the shortcut heading in place before and after a visit to Settings", async () => {
  const { page } = await openLibrary();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/articles/all");

  async function shortcutTitlePosition() {
    await page.getByRole("button", { name: /Open keyboard shortcut reference/ }).click();
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const heading = dialog.getByRole("heading", { name: "Keyboard shortcuts" });
    await heading.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const position = await heading.evaluate((title) => title.getBoundingClientRect().left);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    return position;
  }

  const before = await shortcutTitlePosition();
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("tab", { name: "Appearance" }).waitFor();
  await page.goBack();
  expect(await shortcutTitlePosition()).toBeCloseTo(before, 0);
});

it("replaces a previous article search when the reader uses Find again", async () => {
  const { page } = await openLibrary();
  await page.goto("/articles/all?q=spring");
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  await page.keyboard.press("Meta+f");
  await page.keyboard.type("summer");
  await page.keyboard.press("Enter");
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("summer");
  await page.getByRole("button", { name: "Open summer" }).waitFor();
});

it("lets J open the first search result after returning from Settings with G A", async ({
  expect,
}) => {
  const { page, feed, story } = await openLibrary();
  await page.goto(`/feeds/${feed.id}/all`);
  const spring = page.getByRole("button", { name: "Open spring" });
  await spring.waitFor();
  await page.keyboard.press("Control+f");
  const search = page.getByRole("searchbox", { name: "Search articles" });
  await search.fill("spring");
  await search.press("Enter");
  await page.waitForURL(`**/feeds/${feed.id}/all?q=spring`);
  await page.getByRole("button", { name: "Open summer" }).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("tab", { name: "Appearance" }).waitFor();
  await page.keyboard.press("g");
  await page.keyboard.press("a");
  await page.waitForURL("**/articles/all?q=spring");
  await spring.waitFor();
  expect(await search.inputValue()).toBe("spring");
  await page.keyboard.press("j");
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/articles/${story.id}`);
  await page.goBack();
  await spring.waitFor();
  expect(await search.inputValue()).toBe("spring");
});

async function openEditions() {
  const host = await openTestReader();
  const page = await host.reader("navigator");
  const device = await host.login("navigator");
  const { database } = host;
  const parent = database.folders.createFolder(1, { name: "Research" });
  const folder = database.folders.createFolder(1, { name: "Journals", parentId: parent.id });
  const feed = await subscribeToFeed(
    database,
    "https://journal.test/press.xml",
    {
      title: "Press",
      siteUrl: null,
      articles: backlogArticles(
        "Edition",
        Array.from({ length: 3 }, () => ({ feedContentHtml: "<p>Daily report.</p>" })),
      ),
    },
    folder.id,
  );
  return { page, device, database, parent, folder, feed };
}

it.for(["feed", "parent folder", "move"] as const)(
  "applies a new reading order from another device to the open list after a %s change",
  async (change, { expect }) => {
    const { page, device, database, parent, folder, feed } = await openEditions();
    // Watch the folder for a feed change, and the feed for inherited changes.
    await page.goto(change === "feed" ? `/folders/${folder.id}/all` : `/feeds/${feed.id}/all`);
    const first = page.getByRole("button", { name: /^Open Edition / }).first();
    expect(await first.textContent()).toBe("Open Edition 0000");
    const endpoint =
      change === "parent folder" ? `/api/folders/${parent.id}` : `/api/feeds/${feed.id}`;
    const data =
      change === "move"
        ? {
            folderId: database.folders.createFolder(1, { name: "Archive", sortDirection: "oldest" })
              .id,
          }
        : { sortDirection: "oldest" };
    const result = await device.request.patch(endpoint, { data });
    expect(result.status()).toBe(200);
    await expect.poll(() => first.textContent(), { timeout: 3000 }).toBe("Open Edition 0002");
  },
);

it("follows remote feed renames until the reader types a new name", async ({ expect }) => {
  const { page, device, feed } = await openEditions();
  await page.goto(`/feeds/${feed.id}/all`);
  await page.getByRole("button", { name: "Manage Press" }).click();
  await page.getByRole("menuitem", { name: "Rename feed" }).click();
  const name = page.getByLabel("Feed name");
  const save = page.getByRole("button", { name: "Save name" });
  const rename = async (title: string) => {
    const result = await device.request.patch(`/api/feeds/${feed.id}`, { data: { title } });
    expect(result.ok()).toBe(true);
    await page.getByRole("dialog").getByText(title, { exact: true }).waitFor();
  };
  expect(await name.inputValue()).toBe("Press");
  await rename("Morning edition");
  expect(await name.inputValue()).toBe("Morning edition");
  expect(await save.isEnabled()).toBe(false);
  await name.fill("My newspaper");
  await rename("Evening edition");
  expect(await name.inputValue()).toBe("My newspaper");
  await save.click();
  await page.getByRole("heading", { name: "My newspaper", exact: true }).waitFor();
});

it("uses the changed reading order when returning from Saved to a cached feed", async ({
  expect,
}) => {
  const { page, device, feed } = await openEditions();
  await page.goto(`/feeds/${feed.id}/all`);
  const first = page.getByRole("button", { name: /^Open Edition / }).first();
  expect(await first.textContent()).toBe("Open Edition 0000");
  await page
    .getByRole("button", { name: /^Saved / })
    .first()
    .click();
  await page.getByRole("heading", { name: "Saved", exact: true }).waitFor();
  const update = await device.request.patch(`/api/feeds/${feed.id}`, {
    data: { title: "Evening edition", sortDirection: "oldest" },
  });
  expect(update.ok()).toBe(true);
  await page.getByTitle("Evening edition", { exact: true }).waitFor();
  await page.goBack();
  await expect.poll(() => first.textContent(), { timeout: 3000 }).toBe("Open Edition 0002");
});

it("keeps the marked article in the unread list while renaming its folder", async () => {
  const { page, folder } = await openLibrary();
  await page.goto(`/folders/${folder.id}/unread`);
  await page.getByRole("button", { name: "Mark spring as read", exact: true }).click();
  const undo = page.getByRole("button", { name: "Mark spring as unread", exact: true });
  await undo.waitFor();
  await page.getByRole("button", { name: "Manage Journals", exact: true }).click();
  await page.getByRole("menuitem", { name: "Folder settings", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Folder settings" });
  await editor.getByLabel("Folder name").fill("Scientific journals");
  await editor.getByRole("button", { name: "Save folder" }).click();
  await editor.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Scientific journals", exact: true }).waitFor();
  expect(await undo.isVisible()).toBe(true);
});

it("keeps a folder's new location and reading order when another device saves its name", async () => {
  const { host, page, folder } = await openLibrary();
  const parent = host.database.folders.createFolder(1, { name: "Research" });
  await page.goto(`/folders/${folder.id}/all`);
  await page.getByRole("button", { name: "Manage Journals", exact: true }).click();
  await page.getByRole("menuitem", { name: "Folder settings", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Folder settings" });
  await editor.getByLabel("Folder name").fill("Scientific journals");
  const device = await host.login("navigator");
  const update = await device.request.patch(`/api/folders/${folder.id}`, {
    data: { parentId: parent.id, sortDirection: "oldest" },
  });
  expect(update.ok()).toBe(true);
  await editor.getByRole("button", { name: "Save folder" }).click();
  await editor.waitFor({ state: "detached" });
  const library = await (await device.request.get("/api/bootstrap")).json();
  expect(library.folders).toContainEqual(
    expect.objectContaining({
      id: folder.id,
      name: "Scientific journals",
      parentId: parent.id,
      sortDirection: "oldest",
    }),
  );
  expect(
    (await (await device.request.get(`/api/articles?folderId=${parent.id}&state=all`)).json())
      .articles,
  ).toHaveLength(3);
});

it("lets readers manage a folder they created before subscribing to any feeds", async ({
  expect,
}) => {
  const host = await openTestReader();
  const page = await host.reader("organizer");
  await page.goto("/articles/unread");
  const sidebar = page.getByRole("complementary", { name: "Primary navigation" });
  await sidebar.getByRole("button", { name: "Add subscription or folder" }).click();
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await page.getByLabel("Folder name").fill("Newsletters");
  await page.getByRole("button", { name: "Create folder" }).click();
  await page.getByText("Created Newsletters", { exact: true }).waitFor();
  const folder = sidebar.getByRole("button", { name: "Newsletters", exact: true });
  expect(await sidebar.getByRole("button", { name: "Add your first feed" }).isVisible()).toBe(true);
  await expect.poll(() => folder.isVisible()).toBe(true);
  await folder.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Folder settings" }).waitFor();
  expect(await page.getByRole("menuitem", { name: "Add feed to folder" }).count()).toBe(0);
  await page.getByRole("menuitem", { name: "Folder settings" }).click();
  expect(await page.getByLabel("Folder name").inputValue()).toBe("Newsletters");
  expect(await page.getByRole("button", { name: "Save folder" }).isEnabled()).toBe(false);
});

it("opens a subscription from the mobile drawer and dismisses both panels", async () => {
  const { page, feed } = await openLibrary();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/articles/all");
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await page.getByRole("button", { name: /Jump to/ }).click();
  await page.getByRole("option", { name: /News/ }).click();
  await page.getByRole("heading", { name: feed.title, exact: true }).waitFor();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  expect(new URL(page.url()).pathname).toBe(`/feeds/${feed.id}/unread`);
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await page.getByRole("heading", { name: "Manage feeds", exact: true }).waitFor();
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Primary navigation" });
  await drawer.waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  expect(new URL(page.url()).pathname).toBe("/feeds");
});

it("keeps keyboard focus in the mobile navigation drawer", async ({ expect }) => {
  const { page, feed } = await openLibrary();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/feeds/${feed.id}/all`);
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  const opener = page.getByRole("button", { name: "Open navigation", exact: true });
  const drawer = page.getByRole("dialog", { name: "Primary navigation" });
  const close = drawer.getByRole("button", { name: "Close navigation", exact: true });
  const isFocused = (element: typeof close) =>
    element.evaluateAll((nodes) => nodes.some((node) => node === document.activeElement));

  await opener.focus();
  await page.keyboard.press("Enter");
  expect(await isFocused(close)).toBe(true);
  await page.locator(".reader-options-trigger").focus();
  expect(await isFocused(close)).toBe(true);
  await page.keyboard.press("Enter");
  await drawer.waitFor({ state: "hidden" });
  expect(await isFocused(opener)).toBe(true);

  const article = page.getByRole("button", { name: "Open spring" });
  await article.focus();
  await page.keyboard.press("Enter");
  const title = page.locator(".article-swipe-layer.is-active h2");
  await title.waitFor();
  const articleUrl = page.url();
  const articleTitle = await title.textContent();
  await opener.focus();
  await page.keyboard.press("Enter");

  expect(await isFocused(close)).toBe(true);
  await page.keyboard.press("ArrowRight");
  expect(page.url()).toBe(articleUrl);

  const logout = drawer.getByRole("button", { name: "Log out navigator" });
  const brand = drawer.locator(".brand");
  await page.keyboard.press("Shift+Tab");
  expect(await isFocused(brand)).toBe(true);
  await page.keyboard.press("Shift+Tab");
  expect(await isFocused(logout)).toBe(true);
  await page.keyboard.press("Tab");
  expect(await isFocused(brand)).toBe(true);
  await page.keyboard.press("Tab");
  expect(await isFocused(close)).toBe(true);

  const add = drawer.getByRole("button", { name: "Add subscription or folder" });
  await add.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Add subscription or folder" });
  await menu.waitFor();
  await expect
    .poll(() => menu.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await expect.poll(() => isFocused(add)).toBe(true);

  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  expect(page.url()).toBe(articleUrl);
  expect(await title.textContent()).toBe(articleTitle);
  expect(await isFocused(opener)).toBe(true);

  await page.keyboard.press("Escape");
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/feeds/${feed.id}/all`);
  await expect.poll(() => isFocused(article)).toBe(true);
});

it("keeps the compact navigation drawer readable after hiding the desktop sidebar with reduced motion", async () => {
  const { page } = await openLibrary();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/articles/unread");
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  await page.evaluate(() => document.fonts.ready);

  async function drawerImage() {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Primary navigation" });
    await drawer.getByText("Journals", { exact: true }).waitFor();
    return drawer.screenshot({ animations: "disabled" });
  }

  const expanded = await drawerImage();
  await page.getByRole("button", { name: "Close navigation", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Hide sidebar", exact: true }).click();
  await page.getByRole("button", { name: "Show sidebar", exact: true }).waitFor();
  // The desktop preference must not expose the articles behind the drawer.
  const collapsed = await drawerImage();
  expect(collapsed.equals(expanded)).toBe(true);
});
