import type { Page } from "playwright-core";
import { expect, it, onTestFinished } from "vitest";
import { addJournal, backlogArticles, subscribeToFeed } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

async function openLibrary() {
  const host = await startHostedReader();
  onTestFinished(() => host.close());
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

it("keeps a failed unsubscribe visible in the confirmation dialog until the reader retries", async () => {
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

it("keeps the open article when the reader unsubscribes from another feed", async () => {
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

it("returns to the same search across all subscriptions after deleting the open folder", async () => {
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

it("keeps the saved article in view when another device removes the selected feed", async () => {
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

it("keeps arrow keys on Rules from opening and marking a previous article as read", async () => {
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

it("keeps Next usable after opening the penultimate result while another page loads", async () => {
  const host = await startHostedReader();
  onTestFinished(() => host.close());
  const page = await host.reader("navigator");
  for (let index = 0; index < 11; index++) {
    const title = `Journal ${index}`;
    await subscribeToFeed(host.database, `https://journal.test/${index}.xml`, {
      title,
      siteUrl: null,
      articles: backlogArticles(title, 10),
    });
  }
  const { articles } = host.database.articles.listArticlePage(1, { state: "all", limit: 100 });
  const held = host.holdResponse(/\/api\/articles\?cursor=/);
  try {
    await page.goto("/articles/all");
    const open = (title: string) =>
      page.getByRole("button", { name: `Open ${title}`, exact: true });
    const first = articles[0];
    const previous = articles.at(-2);
    const last = articles.at(-1);
    if (!first || !previous || !last) throw new Error("Missing journal entries");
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

it("loads the selected folder after leaving a missing article through Settings", async () => {
  const { page } = await openLibrary();
  await page.goto("/articles/999999999");
  await page.getByRole("alert").waitFor();
  await reopenJournalsThroughSettings(page);
  await expect.poll(() => page.getByRole("button", { name: "Open spring" }).count()).toBe(1);
});

it("removes a newly read article when returning to Unread through Settings", async () => {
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

it("lets J open the first search result after returning from Settings with G A", async () => {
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

it("lets readers manage a folder they created before subscribing to any feeds", async () => {
  const host = await startHostedReader();
  onTestFinished(() => host.close());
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
  await page.getByRole("menuitem", { name: "Folder settings" }).click();
  expect(await page.getByLabel("Folder name").inputValue()).toBe("Newsletters");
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
