import type { ServerResponse } from "node:http";
import type { BrowserContext, Page } from "playwright-core";
import { describe, it } from "vitest";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { createTestAuth } from "../helpers/session.js";
import { openBrowserContext } from "./diagnostics.js";
import { anchor, bottom, enableUnreadCounts, getReader } from "./reader-browser-fixture.js";

async function otherDevice(): Promise<BrowserContext> {
  const { expect, origin } = getReader();
  const device = await openBrowserContext({ baseURL: origin });
  const login = await device.request.post("/api/auth/login", {
    data: { username: "virtual-reader", password: "reader-password" },
  });
  expect(login.status()).toBe(200);
  await enableUnreadCounts(device);
  return device;
}

async function openFeed(device: BrowserContext, feedId: number): Promise<Page> {
  const { origin } = getReader();
  const page = await device.newPage();
  page.setDefaultTimeout(5000);
  const connected = page.waitForResponse((response) =>
    response.url().includes("/api/refresh/events"),
  );
  await page.goto(`${origin}feeds/${feedId}/all`);
  await page
    .locator('.reading-workspace[aria-busy="false"] .virtual-article-row')
    .first()
    .waitFor();
  await connected;
  return page;
}

async function deliverArticle(sample: ReturnType<typeof seedReaderBacklog>, title: string) {
  const { context, database, expect } = getReader();
  const example = sample.articles[0];
  if (!example) throw new Error("Missing sample article");
  const { feed } = sample;
  database.feeds.updateFeed(1, feed.id, { paused: false });
  database.ingestion.completeRefresh(sample.sourceId, {
    ...sample.refresh,
    parsed: {
      title: feed.title,
      siteUrl: null,
      articles: [
        {
          ...example,
          externalId: title,
          title,
          url: null,
          publishedAt: new Date(Date.UTC(2026, 8, 24)).toISOString(),
        },
      ],
    },
  });
  const result = await context.request.patch(`/api/feeds/${feed.id}`, {
    data: { title: feed.title },
  });
  expect(result.ok()).toBe(true);
}

const unreadCount = (page: Page) =>
  page.locator(".quick-links .nav-item").first().locator(".nav-count").getAttribute("title");

async function expectLoadedCount(page: Page, count: number) {
  const { expect } = getReader();
  const row = page.locator(".virtual-article-row").first();
  await expect.poll(() => row.getAttribute("aria-setsize")).toBe(String(count));
}

describe("reader state across devices and tabs", () => {
  it("previews a folder and saves only the feed selected by its address", async () => {
    const { context, database, expect } = getReader();
    const parent = database.folders.createFolder(1, { name: "Research" });
    const child = database.folders.createFolder(1, { name: "Journals", parentId: parent.id });
    const first = seedReaderBacklog(database, "Publication A", 1);
    const second = seedReaderBacklog(database, "Publication B", 2);
    for (const { feed } of [first, second]) {
      database.feeds.updateFeed(1, feed.id, { folderId: child.id, title: "Weekly" });
    }
    const rule = database.rules.createRule(1, {
      feedId: first.feed.id,
      name: "Skip publications",
      action: "hide",
      conditions: [{ field: "title", pattern: "Publication" }],
      conditionOperator: "or",
    });
    const page = await openFeed(context, second.feed.id);
    try {
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Edit Skip publications" }).click();
      const dialog = page.getByRole("dialog", { name: "Edit rule" });
      const scope = dialog.getByRole("combobox", { name: "Apply to" });
      const search = page.getByRole("combobox", { name: "Search feeds or folders" });
      await dialog.getByText("1 match", { exact: true }).waitFor();
      await scope.click();
      await search.fill("research journals");
      await page.getByRole("option", { name: "Research / Journals", exact: true }).click();
      await dialog.getByText("3 matches", { exact: true }).waitFor();
      await scope.click();
      await search.fill("weekly publication%20B.xml");
      await search.press("Enter");
      await dialog.getByText("2 matches", { exact: true }).waitFor();
      await scope.click();
      await search.fill("Publication%20A.xml");
      await search.press("Escape");
      await dialog.getByRole("button", { name: "Save rule" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(database.rules.getRule(1, rule.id)).toMatchObject({
        feedId: second.feed.id,
        folderId: null,
      });
    } finally {
      database.rules.deleteRule(1, rule.id);
      await page.close();
    }
  });

  it("previews either condition by default and narrows the results when both are required", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Journal issues", 3);
    const page = await openFeed(context, feed.id);
    try {
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Add rule", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Text to match for condition 1").fill("Journal issues 0001");
      await dialog.getByRole("button", { name: "Add condition" }).click();
      await dialog.getByLabel("Text to match for condition 2").fill("Journal issues 0002");
      const matches = dialog.getByRole("list", { name: "Matching articles" });
      await matches.getByText("Journal issues 0001").waitFor();
      await matches.getByText("Journal issues 0002").waitFor();
      await dialog.getByRole("button", { name: "Match all" }).click();
      await dialog.getByText("No matching articles.").waitFor();
      expect(await matches.count()).toBe(0);
      await dialog.getByRole("button", { name: "Match any" }).click();
      await dialog.getByText("2 matches", { exact: true }).waitFor();
      await dialog.getByRole("button", { name: /Remove condition 1/ }).click();
      await dialog.getByText("1 match", { exact: true }).waitFor();
      await matches.getByText("Journal issues 0002").waitFor();
      await dialog.getByRole("button", { name: "Hide from article" }).click();
      const phrase = dialog.getByLabel("Contains", { exact: true });
      expect(await phrase.inputValue()).toBe("Journal issues 0002");
      await phrase.fill("Other phrase");
      await dialog.getByRole("button", { name: "Filter articles" }).click();
      await matches.getByText("Journal issues 0002").waitFor();
      await dialog.getByRole("button", { name: "Hide from article" }).click();
      expect(await phrase.inputValue()).toBe("Other phrase");
    } finally {
      await page.close();
    }
  });

  it("previews edits against hidden and visible posts without applying them until saved", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Draft stories", 5);
    const rule = database.rules.createRule(1, {
      feedId: feed.id,
      name: "Skip drafts",
      action: "hide",
      conditions: [{ field: "title", pattern: "0001" }],
      conditionOperator: "or",
    });
    const page = await openFeed(context, feed.id);
    try {
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Edit Skip drafts" }).click();
      const dialog = page.getByRole("dialog");
      const matches = dialog.getByRole("list", { name: "Matching articles", exact: true });
      await matches.getByText("Draft stories 0001").waitFor();
      const pattern = dialog.getByLabel("Text to match for condition 1");
      await pattern.fill("draft");
      const expand = dialog.getByRole("button", { name: "Show all 5 matches" });
      await expand.waitFor();
      expect(await matches.getByRole("listitem").count()).toBe(3);
      await expand.click();
      const links = matches.getByRole("link");
      expect(await links.count()).toBe(5);
      const title = await links
        .last()
        .getByText(/Draft stories \d{4}/)
        .innerText();
      const popup = page.waitForEvent("popup");
      await links.last().click();
      const article = await popup;
      try {
        await article.getByRole("heading", { name: title }).waitFor({ timeout: 5000 });
        expect(new URL(article.url()).pathname).toMatch(/^\/articles\/\d+$/);
      } finally {
        await article.close();
      }
      expect(await pattern.inputValue()).toBe("draft");
      await dialog.getByRole("button", { name: "Show less" }).click();
      expect(await links.count()).toBe(3);
      await pattern.fill("0003");
      await dialog.getByText("1 match", { exact: true }).waitFor();
      await matches.getByText("Draft stories 0003").waitFor();
      expect(await links.count()).toBe(1);
      expect(await pattern.inputValue()).toBe("0003");
      expect(database.rules.getRule(1, rule.id)).toEqual(rule);
      await dialog.getByRole("button", { name: "Save rule" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(database.rules.getRule(1, rule.id)?.conditions).toEqual([
        { field: "title", pattern: "0003" },
      ]);
    } finally {
      database.rules.deleteRule(1, rule.id);
      await page.close();
    }
  });

  it("reaches every matching article across preview pages and resets when the draft changes", async () => {
    const { context, database, expect } = getReader();
    const { feed, articles } = seedReaderBacklog(database, "Collected notes A", 53);
    const second = seedReaderBacklog(database, "Collected notes B", 60);
    const expected = [...articles, ...second.articles].map(({ title }) => title).sort();
    const page = await openFeed(context, feed.id);
    try {
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Add rule", exact: true }).click();
      const dialog = page.getByRole("dialog");
      const pattern = dialog.getByLabel("Text to match for condition 1");
      await pattern.fill("Collected notes");
      await dialog.getByRole("button", { name: "Show all 113 matches" }).click();
      const list = dialog.getByRole("list", { name: "Matching articles" });
      const titles = list.getByText(/^Collected notes [AB] \d{4}$/);
      let loaded = await titles.count();
      while (loaded < expected.length) {
        await titles.last().scrollIntoViewIfNeeded();
        await expect.poll(() => titles.count()).toBeGreaterThan(loaded);
        loaded = await titles.count();
      }
      expect((await titles.allTextContents()).sort()).toEqual(expected);
      await pattern.fill("Collected notes B 004");
      await dialog.getByText("10 matches", { exact: true }).waitFor();
      expect(await titles.count()).toBe(10);
      expect(
        (await titles.allTextContents()).every((title) =>
          title.startsWith("Collected notes B 004"),
        ),
      ).toBe(true);
    } finally {
      await page.close();
    }
  });

  it("explains hidden posts, follows rule changes and preserves the visible unread count", async () => {
    const { database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Filtered stories", 3);
    const hide = database.rules.createRule(1, {
      feedId: feed.id,
      name: "Skip announcements",
      action: "hide",
      conditions: [{ field: "title", pattern: "0001" }],
      conditionOperator: "and",
    });
    const reader = await otherDevice();
    const page = await openFeed(reader, feed.id);
    const device = await otherDevice();
    try {
      const before = await unreadCount(page);
      const post = page.getByRole("button", { name: "Open Filtered stories 0001" });
      expect(await post.count()).toBe(0);
      expect(await page.getByRole("button", { name: /^Hidden/ }).count()).toBe(0);
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Hidden articles" }).click();
      await post.waitFor();
      const reason = page.getByText(/Hidden by “Skip announcements”/);
      await reason.waitFor();
      const added = await device.request.post("/api/rules", {
        data: {
          feedId: feed.id,
          name: "Originals",
          action: "keep",
          conditions: [
            { field: "title", pattern: "0000" },
            { field: "title", pattern: "0002" },
          ],
          conditionOperator: "or",
        },
      });
      expect(added.status()).toBe(200);
      await expect.poll(() => reason.innerText()).toContain("Originals");
      await post.click();
      const active = page.locator(".article-swipe-layer.is-active");
      await active.locator("summary").click();
      await active.getByText(/Title contains “0001”/).waitFor();
      await page.getByRole("button", { name: "Mark as unread (U)" }).waitFor();
      await page.getByRole("button", { name: "Back to articles" }).click();
      await post.waitFor();
      expect(await unreadCount(page)).toBe(before);
      await page.getByRole("heading", { name: "Hidden articles", exact: true }).waitFor();
      await device.request.delete(`/api/rules/${hide.id}`);
      await reason.waitFor({ state: "detached" });
      await post.waitFor();
      await post.click();
      await active.locator("summary").click();
      await active.getByText(/Title contains “0000” OR Title contains “0002”/).waitFor();
      await page.getByRole("button", { name: "Back to articles" }).click();
      await device.request.delete(`/api/rules/${(await added.json()).id}`);
      await page.getByRole("heading", { name: "No hidden articles" }).waitFor();
      await page.getByRole("button", { name: "Back to rules" }).click();
      await page.getByRole("button", { name: "Add rule", exact: true }).waitFor();
      await page.getByText(feed.title, { exact: true }).click();
      await page.getByRole("button", { name: "2 Unread", exact: true }).waitFor();
      await page.getByRole("button", { name: "All articles", exact: true }).click();
      await post.waitFor();
    } finally {
      await device.close();
      await reader.close();
    }
  });

  it("opens hidden articles across feeds from Rules and remembers the selected feed on mobile", async () => {
    const { context, database, expect, origin } = getReader();
    const { feed } = seedReaderBacklog(database, "Journal A", 2);
    seedReaderBacklog(database, "Journal B", 2);
    const hide = database.rules.createRule(1, {
      name: "Skip journal digests",
      action: "hide",
      conditions: [
        { field: "title", pattern: "Journal" },
        { field: "title", pattern: "0001" },
      ],
      conditionOperator: "and",
    });
    const page = await openFeed(context, feed.id);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Reader options" }).click();
      await page.getByRole("menuitemradio", { name: "All articles" }).waitFor();
      expect(await page.getByRole("menuitemradio", { name: /^Hidden/ }).count()).toBe(0);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Open navigation" }).click();
      await page.getByRole("button", { name: /^Rules/ }).click();
      await page.getByRole("button", { name: "Hidden articles" }).click();
      const first = page.getByRole("button", { name: "Open Journal A 0001" });
      const second = page.getByRole("button", { name: "Open Journal B 0001" });
      await first.waitFor();
      await second.waitFor();
      const filter = page.getByRole("combobox", { name: "Filter by feed" });
      await filter.click();
      await page.getByRole("option", { name: feed.title, exact: true }).click();
      await second.waitFor({ state: "detached" });
      await page.reload();
      await first.click();
      await page.getByRole("button", { name: "Back to articles" }).click();
      await first.waitFor();
      expect(await filter.textContent()).toContain(feed.title);
      expect(await second.count()).toBe(0);
      await filter.click();
      await page.getByRole("option", { name: "All feeds", exact: true }).click();
      await second.waitFor();

      await filter.click();
      await page.getByRole("option", { name: feed.title, exact: true }).click();
      await second.waitFor({ state: "detached" });
      const bookmark = page.url();
      expect((await page.request.delete(`${origin}api/feeds/${feed.id}`)).status()).toBe(204);
      await second.waitFor();
      await page.goto(bookmark);
      await second.waitFor();
      expect(await filter.textContent()).toContain("All feeds");
    } finally {
      await page.close();
      database.rules.deleteRule(1, hide.id);
    }
  });

  it("opens another feed and receives its deliveries while the previous read is pending", async () => {
    const { context, database, expect } = getReader();
    const source = seedReaderBacklog(database, "First destination", 3);
    const target = seedReaderBacklog(database, "Next destination", 3);
    const page = await openFeed(context, source.feed.id);
    const pending = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      await page.route(/\/api\/articles\/(?:\d+\/state|mark-read)$/, async (route) => {
        pending.resolve();
        await release.promise;
        await route.continue();
      });
      await page.getByRole("button", { name: "Open First destination 0000", exact: true }).click();
      await pending.promise;
      const select = (feedId: number) =>
        page.locator(`button.feed-nav-item[data-management-feed-id="${feedId}"]`).click();
      await select(target.feed.id);
      await page.getByText("Next destination 0000", { exact: true }).waitFor();
      await deliverArticle(target, "New in the second feed");
      await page.getByText("New in the second feed", { exact: true }).waitFor();
      const finished = page.waitForResponse(/\/api\/articles\/(?:\d+\/state|mark-read)$/);
      release.resolve();
      await (await finished).finished();
      await select(source.feed.id);
      await page.getByText("First destination 0001", { exact: true }).waitFor();
      expect(await page.getByText("First destination 0000", { exact: true }).count()).toBe(0);
    } finally {
      release.resolve();
      await page.close();
    }
  });

  it("prepares a feed and article on hover without navigating or marking anything read", async () => {
    const { context, database, expect } = getReader();
    const first = seedReaderBacklog(database, "Current feed", 2);
    const { feed } = seedReaderBacklog(database, "Prepared feed", 6);
    const article = database.articles.listArticlePage(1, { feedId: feed.id, state: "all" })
      .articles[3];
    if (!article) throw new Error("Missing article to prepare");
    const page = await openFeed(context, first.feed.id);
    try {
      const before = await unreadCount(page);
      const feedButton = page.locator(`button.feed-nav-item[data-management-feed-id="${feed.id}"]`);
      const list = page.waitForResponse(
        (response) => new URL(response.url()).searchParams.get("feedId") === String(feed.id),
      );
      await feedButton.hover();
      await (await list).finished();
      await page.getByText("Current feed 0000", { exact: true }).waitFor();
      await feedButton.click();
      const button = page.getByRole("button", { name: `Open ${article.title}`, exact: true });
      const detail = page.waitForResponse(`**/api/articles/${article.id}`);
      await button.hover();
      await (await detail).finished();
      expect(database.articles.getArticle(1, article.id)?.isRead).toBe(false);
      expect(await unreadCount(page)).toBe(before);
      expect(new URL(page.url()).pathname).toBe(`/feeds/${feed.id}/unread`);
      await button.click();
      await page
        .locator(".article-swipe-layer.is-active .article-content")
        .getByText("Introduction 3.")
        .waitFor();
      await expect.poll(() => database.articles.getArticle(1, article.id)?.isRead).toBe(true);
      await expect.poll(() => unreadCount(page).then(Number)).toBe(Number(before) - 1);
    } finally {
      await page.close();
    }
  });

  it("keeps a save made while the article is still downloading", async () => {
    const { context, database, expect, holdResponse } = getReader();
    const { feed } = seedReaderBacklog(database, "Delayed article", 6);
    const article = database.articles.listArticlePage(1, { feedId: feed.id, state: "all" })
      .articles[3];
    if (!article) throw new Error("Missing article to save");
    database.articles.updateArticleState(1, article.id, { isRead: true });
    const page = await openFeed(context, feed.id);
    const endpoint = `/api/articles/${article.id}`;
    const pending = holdResponse(endpoint);
    try {
      const open = page.getByRole("button", { name: `Open ${article.title}`, exact: true });
      await open.hover();
      expect(await pending.ready).toBe(200);
      const saved = page.waitForResponse(`**/api/articles/${article.id}/state`);
      await page.getByRole("button", { name: `Save ${article.title}`, exact: true }).click();
      await (await saved).finished();
      expect(database.articles.getArticle(1, article.id)?.isSaved).toBe(true);
      const delivered = page.waitForResponse(endpoint);
      pending.release();
      await (await delivered).finished();
      await open.click();
      await page
        .locator(".article-swipe-layer.is-active .article-content")
        .getByText("Introduction 3.")
        .waitFor();
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: `Remove ${article.title} from Saved`, exact: true })
        .waitFor();
    } finally {
      await page.close();
    }
  });

  it.each(["save", "refresh"])(
    "keeps newly extracted text when an earlier %s finishes late",
    async (operation) => {
      const { context, database, expect, holdResponse, origin } = getReader();
      const { feed } = seedReaderBacklog(
        database,
        `Delayed ${operation}`,
        1,
        new URL(origin).origin,
      );
      const [article] = database.articles.listArticlePage(1, {
        feedId: feed.id,
        state: "all",
      }).articles;
      if (!article) throw new Error("Missing story");
      const { id } = article;
      database.articles.updateArticleState(1, id, { isRead: true });
      const page = await openFeed(context, feed.id);
      try {
        await page.locator(".article-open-button").first().click();
        const body = page.locator(".article-swipe-layer.is-active .article-content");
        await body.getByText("Introduction 0.").waitFor();
        const endpoint = `/api/articles/${id}${operation === "save" ? "/state" : ""}`;
        const pending = holdResponse(endpoint);
        if (operation === "save") {
          await page.keyboard.press("s");
        } else {
          const result = await context.request.patch(`/api/feeds/${feed.id}`, {
            data: { title: `${feed.title} edited` },
          });
          expect(result.ok()).toBe(true);
        }
        expect(await pending.ready).toBe(200);
        database.extractions.requestExtraction(1, id);
        const job = database.extractions.claimExtraction(id);
        if (!job) throw new Error("Missing extraction job");
        database.extractions.completeExtraction(job, {
          contentHtml: "<p>Newly extracted text.</p>",
          contentSource: "article",
          status: "complete",
          error: null,
          imageUrl: null,
        });
        await page.keyboard.press("w");
        await body.getByText("Newly extracted text.").waitFor();
        const delayed = page.waitForResponse(endpoint);
        pending.release();
        await (await delayed).finished();
        await page.keyboard.press("Escape");
        await page.locator(".article-open-button").first().click();
        await body.waitFor();
        expect(await body.textContent()).toContain("Newly extracted text.");
        expect(database.articles.getArticle(1, id)?.isSaved).toBe(operation === "save");
      } finally {
        await page.close();
      }
    },
  );

  it("shows the full article when returning to its feed after reading another feed", async () => {
    const { context, database } = getReader();
    const first = seedReaderBacklog(database, "Return visit", 5);
    const second = seedReaderBacklog(database, "Other feed", 2);
    const page = await openFeed(context, first.feed.id);
    const button = page.getByRole("button", { name: "Open Return visit 0002", exact: true });
    const body = page.locator(".article-swipe-layer.is-active .article-content");
    try {
      await button.click();
      await body.getByText("Introduction 2.").waitFor();
      await page.getByRole("button", { name: "Back to articles", exact: true }).click();
      await button.waitFor();
      await page
        .locator(`button.feed-nav-item[data-management-feed-id="${second.feed.id}"]`)
        .click();
      await page.getByText("Other feed 0000", { exact: true }).waitFor();
      await page.goBack();
      await button.click();
      await body.getByText("Introduction 2.").waitFor();
    } finally {
      await page.close();
    }
  });

  it("downloads an unread article once and keeps its text while marking it read", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "First opening", 7);
    const page = await openFeed(context, feed.id);
    const article = database.articles.listArticlePage(1, { feedId: feed.id, state: "all" })
      .articles[3];
    if (!article) throw new Error("Missing unread article");
    const detail = `/api/articles/${article.id}`;
    const bodies: string[] = [];
    const gate = Promise.withResolvers<void>();
    try {
      await page.route(`**${detail}`, async (route) => {
        await gate.promise;
        await route.continue();
      });
      page.on("response", (response) => {
        const path = new URL(response.url()).pathname;
        if (path === detail || path === `${detail}/state`) bodies.push(path);
      });
      await page.getByRole("button", { name: `Open ${article.title}`, exact: true }).click();
      await page
        .locator(".article-swipe-layer.is-active .article-content")
        .getByText("Introduction 3.")
        .waitFor();
      gate.resolve();
      expect(database.articles.getArticle(1, article.id)?.isRead).toBe(true);
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: `Mark ${article.title} as unread`, exact: true })
        .waitFor();
      expect(bodies).toHaveLength(1);
    } finally {
      gate.resolve();
      await page.close();
    }
  });

  it("still opens the full text and preserves the unread count if the read update fails", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Interrupted update", 5);
    const page = await openFeed(context, feed.id);
    try {
      const before = await unreadCount(page);
      await page.route(/\/api\/articles\/\d+\/state$/, (route) => route.abort());
      await page.getByRole("button", { name: "Open Interrupted update 0003", exact: true }).click();
      await page
        .locator(".article-swipe-layer.is-active .article-content")
        .getByText("Introduction 3.")
        .waitFor();
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: "Mark Interrupted update 0003 as read", exact: true })
        .waitFor();
      expect(await unreadCount(page)).toBe(before);
      expect(
        database.articles.listArticlePage(1, { feedId: feed.id, state: "unread" }).articles,
      ).toHaveLength(5);
    } finally {
      await page.close();
    }
  });

  it("hides preloaded articles until sign-in and catches edits made during the check", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Returning reader", 3);
    const page = await openFeed(context, feed.id);
    const gate = Promise.withResolvers<void>();
    try {
      await page.route("**/api/auth/session", async (route) => {
        await gate.promise;
        await route.continue();
      });
      const bootstrap = page.waitForResponse("**/api/bootstrap");
      const articles = page.waitForResponse((response) =>
        response.url().includes("/api/articles?"),
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      expect((await (await articles).json()).articles[0].feedId).toBe(feed.id);
      await (await bootstrap).finished();
      const renamed = await context.request.patch(`/api/feeds/${feed.id}`, {
        data: { title: "Renamed during sign-in" },
      });
      expect(renamed.ok()).toBe(true);
      expect(await page.locator(".virtual-article-row").count()).toBe(0);
      gate.resolve();
      await page.getByText("Returning reader 0000", { exact: true }).waitFor();
      await page.getByRole("heading", { name: "Renamed during sign-in" }).first().waitFor();
    } finally {
      gate.resolve();
      await page.close();
    }
  });

  it.each(["before subscribing", "while subscribed"])(
    "catches a feed rename %s when startup data arrives late",
    async (timing) => {
      const { context, database, expect, holdResponse } = getReader();
      const { feed } = seedReaderBacklog(database, "Initial name", 3);
      const page = await openFeed(context, feed.id);
      const initial = holdResponse("/api/bootstrap");
      const subscribe = Promise.withResolvers<void>();
      try {
        await page.route("**/api/refresh/events?*", async (route) => {
          await subscribe.promise;
          await route.continue();
        });
        const connected = page.waitForResponse("**/api/refresh/events?*");
        await page.reload({ waitUntil: "domcontentloaded" });
        expect(await initial.ready).toBe(200);
        if (timing === "while subscribed") {
          subscribe.resolve();
          await connected;
        }
        const renamed = await context.request.patch(`/api/feeds/${feed.id}`, {
          data: { title: "Renamed during startup" },
        });
        expect(renamed.ok()).toBe(true);
        subscribe.resolve();
        await connected;
        initial.release();
        await page.getByRole("heading", { name: "Renamed during startup" }).first().waitFor();
      } finally {
        subscribe.resolve();
        await page.close();
      }
    },
  );

  it("discards the previous account's feed when another account signs in between visits", async () => {
    const { database, expect, origin } = getReader();
    const device = await otherDevice();
    try {
      const { feed } = seedReaderBacklog(database, "Private articles", 3);
      const page = await openFeed(device, feed.id);
      await page.goto("about:blank");
      const auth = createTestAuth(database, { maxAccounts: 2 });
      await auth.register("returning-new-reader", "reader-password");
      const login = await device.request.post("/api/auth/login", {
        data: { username: "returning-new-reader", password: "reader-password" },
      });
      expect(login.status()).toBe(200);
      const current = page.waitForResponse(
        (response) => response.url().endsWith("/api/bootstrap") && response.ok(),
      );
      await page.goto(`${origin}articles/unread`);
      expect((await (await current).json()).feeds).toEqual([]);
      await page.getByRole("button", { name: "Log out returning-new-reader" }).waitFor();
      expect(await page.locator(".virtual-article-row").count()).toBe(0);
      expect(await page.getByText("Private articles", { exact: true }).count()).toBe(0);
    } finally {
      await device.close();
    }
  });

  it("shows articles read and saved on another device while this one stays open", async () => {
    const { context, database, expect } = getReader();
    const sample = seedReaderBacklog(database, "Read on another device", 3);
    const device = await otherDevice();
    const page = await openFeed(context, sample.feed.id);
    const [first, second] = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "all",
    }).articles;
    if (!first || !second) throw new Error("The sync fixture has no articles");
    try {
      const before = Number(await unreadCount(page));
      expect(
        (
          await device.request.patch(`/api/articles/${first.id}/state`, {
            data: { isRead: true, isSaved: true },
          })
        ).status(),
      ).toBe(200);
      await page
        .getByRole("button", { name: `Mark ${first.title} as unread`, exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: `Remove ${first.title} from Saved`, exact: true })
        .waitFor();
      await expect.poll(() => unreadCount(page).then(Number)).toBe(before - 1);

      expect(
        (
          await device.request.post("/api/articles/mark-read", {
            data: { articleIds: [second.id] },
          })
        ).status(),
      ).toBe(200);
      await page
        .getByRole("button", { name: `Mark ${second.title} as unread`, exact: true })
        .waitFor();
    } finally {
      await page.close();
      await device.close();
    }
  });

  it("keeps a manual unread choice when returning from the rule editor", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Draft filter", 2);
    const article = database.articles.listArticlePage(1, { feedId: feed.id, state: "all" })
      .articles[1];
    if (!article) throw new Error("Missing article to filter");
    const page = await openFeed(context, feed.id);
    const isRead = () => database.articles.getArticle(1, article.id)?.isRead;
    try {
      await page.getByRole("button", { name: `Open ${article.title}`, exact: true }).click();
      await expect.poll(isRead).toBe(true);
      await page.getByRole("button", { name: "Mark as unread (U)", exact: true }).click();
      await expect.poll(isRead).toBe(false);
      const paragraph = page.getByText("Introduction 1.", { exact: true });
      await paragraph.dblclick({ position: { x: 12, y: 10 } });
      await page.getByRole("button", { name: "Filter articles", exact: true }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Back to article" })
        .last()
        .click();
      await paragraph.waitFor();
      await page.getByRole("button", { name: "Back to articles", exact: true }).click();
      await page
        .getByRole("button", { name: `Mark ${article.title} as read`, exact: true })
        .waitFor();
      expect(isRead()).toBe(false);
    } finally {
      await page.close();
    }
  });

  it("keeps an article marked unread from another device until it is opened again", async () => {
    const { context, database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Read later", 2);
    const [article] = database.articles.listArticlePage(1, {
      feedId: feed.id,
      state: "all",
    }).articles;
    if (!article) throw new Error("Missing article to mark unread");
    const device = await otherDevice();
    const page = await openFeed(context, feed.id);
    const openStory = page.getByRole("button", { name: `Open ${article.title}`, exact: true });
    const isRead = () => database.articles.getArticle(1, article.id)?.isRead;
    try {
      await openStory.click();
      await page.locator(".article-swipe-layer.is-active h2").waitFor();
      await expect.poll(isRead).toBe(true);
      const changed = await device.request.patch(`/api/articles/${article.id}/state`, {
        data: { isRead: false },
      });
      expect(changed.ok()).toBe(true);
      await page.getByRole("button", { name: "Mark as read (U)", exact: true }).first().waitFor();
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: `Mark ${article.title} as read`, exact: true })
        .waitFor();
      expect(isRead()).toBe(false);
      await openStory.click();
      await expect.poll(isRead).toBe(true);
    } finally {
      await page.close();
      await device.close();
    }
  });

  it("removes articles read in another tab from this tab's unread list", async () => {
    const { context, database, expect, origin } = getReader();
    const sample = seedReaderBacklog(database, "Read in another tab", 102);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const [first, second] = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "unread",
    }).articles;
    if (!first || !second) throw new Error("The sync fixture has no articles");
    const row = (title: string) => page.getByRole("button", { name: `Open ${title}`, exact: true });
    try {
      const connected = page.waitForResponse((response) =>
        response.url().includes("/api/refresh/events"),
      );
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await row(first.title).waitFor();
      await connected;

      await page.getByRole("button", { name: `Mark ${second.title} as read`, exact: true }).click();
      await page
        .getByRole("button", { name: `Mark ${second.title} as unread`, exact: true })
        .waitFor();
      await expect.poll(() => database.articles.getArticle(1, second.id)?.isRead).toBe(true);
      // A save elsewhere refreshes the 100 unread matches. The local read stays too.
      expect(
        (
          await context.request.patch(`/api/articles/${first.id}/state`, {
            data: { isSaved: true },
          })
        ).ok(),
      ).toBe(true);
      await page
        .getByRole("button", { name: `Remove ${first.title} from Saved`, exact: true })
        .waitFor();
      await expectLoadedCount(page, 101);
      expect(
        (
          await context.request.patch(`/api/articles/${first.id}/state`, {
            data: { isRead: true },
          })
        ).status(),
      ).toBe(200);
      await row(first.title).waitFor({ state: "detached" });
      // An article this tab marked read keeps its place until the reader leaves the list.
      await row(second.title).waitFor();
    } finally {
      await page.close();
    }
  });

  it.each(["grouped", "magazine"] as const)(
    "shows a corrected headline and body in place in %s",
    async (mode) => {
      const { database, open, origin } = getReader();
      const sample = seedReaderBacklog(database, `Corrections in ${mode}`, 4);
      const original = sample.articles[1];
      if (!original) throw new Error("Missing article to correct");
      const page = await open(mode);
      try {
        await page.goto(`${origin}feeds/${sample.feed.id}/all`);
        const titles = page.locator(".article-list-title");
        await titles.nth(1).filter({ hasText: original.title }).waitFor();
        const title = "Correction from the publisher";
        database.feeds.updateFeed(1, sample.feed.id, { paused: false });
        database.ingestion.completeRefresh(sample.sourceId, {
          ...sample.refresh,
          parsed: {
            title: sample.feed.title,
            siteUrl: null,
            articles: [{ ...original, title, feedContentHtml: "<p>Updated story.</p>" }],
          },
        });
        database.feeds.updateFeed(1, sample.feed.id, { paused: true });
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await titles.nth(1).filter({ hasText: title }).waitFor();
        await page.getByRole("button", { name: `Open ${title}`, exact: true }).click();
        await page.getByText("Updated story.", { exact: true }).first().waitFor();
      } finally {
        await page.close();
      }
    },
  );

  it("shows a new delivery in place of the end message after scrolling past the last article", async () => {
    const { context, database, expect, origin } = getReader();
    const sample = seedReaderBacklog(database, "End of queue", 3);
    const page = await context.newPage();
    try {
      const connected = page.waitForResponse(/\/api\/refresh\/events/);
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await connected;
      await page.getByText("End of queue 0002", { exact: true }).waitFor();
      await bottom(page);
      await expect.poll(async () => (await anchor(page)).id).toBeUndefined();

      await deliverArticle(sample, "Just arrived");
      const row = page.locator(".virtual-article-row").filter({ hasText: "Just arrived" });
      const id = await row.getAttribute("data-article-id");
      await expect.poll(async () => (await anchor(page)).id).toBe(id);
      expect(database.articles.getArticle(1, Number(id))?.isRead).toBe(false);
    } finally {
      await page.close();
    }
  });

  it("keeps the open story together when a new delivery replaces the grouped preview", async () => {
    const { database, expect, open, origin } = getReader();
    const folder = database.folders.createFolder(1, { name: "Reports" });
    const titles = [
      "Tesla and SpaceX end merger talks",
      "Tesla, SpaceX call off merger talks",
      "Weekly roundup",
    ];
    const sample = seedReaderBacklog(
      database,
      "Updates",
      titles.map((title) => ({ title })),
    );
    database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
    const page = await open("grouped");
    try {
      const connected = page.waitForResponse(/\/api\/refresh\/events/);
      await page.goto(`${origin}folders/${folder.id}/unread`);
      await connected;
      await expect
        .poll(() => page.locator(".article-list-title").allTextContents())
        .toEqual([titles[0], titles[2]]);
      await page.getByRole("button", { name: `Open ${titles[0]}` }).click();
      const group = page.getByRole("navigation", { name: "In this group" });
      await group.getByText("1 of 2 articles").waitFor();
      await expect.poll(() => database.feeds.getFeed(1, sample.feed.id)?.unreadCount).toBe(2);
      await deliverArticle(sample, "Morning edition");
      await page
        .locator(".article-list-title")
        .filter({ hasText: "Morning edition" })
        .waitFor({ state: "attached" });
      await page.keyboard.press("j");
      await group.getByText("2 of 2 articles").waitFor();
      await page.keyboard.press("Escape");
      await expect
        .poll(() => page.locator(".article-list-title").allTextContents())
        .toEqual(["Morning edition", titles[2]]);
    } finally {
      await page.close();
    }
  });

  it("keeps every loaded article through repeated deliveries in a single grouped feed", async () => {
    const { database } = getReader();
    const sample = seedReaderBacklog(database, "Daily editions", 105);
    const device = await otherDevice();
    const page = await openFeed(device, sample.feed.id);
    try {
      await page.getByRole("button", { name: "Grouped view", exact: true }).click();
      await page.locator(".mode-grouped .article-list-title").first().waitFor();
      await expectLoadedCount(page, 100);
      await deliverArticle(sample, "Morning edition");
      await expectLoadedCount(page, 101);
      await deliverArticle(sample, "Evening edition");
      await expectLoadedCount(page, 102);
    } finally {
      await device.close();
    }
  });

  it("keeps the last turn of each feed when a Balanced delivery crosses a page boundary", async () => {
    const { context, database, expect, origin } = getReader();
    const folder = database.folders.createFolder(1, { name: "Two streams", ordering: "balanced" });
    const feeds = ["Morning", "Evening"].map((title) => {
      const sample = seedReaderBacklog(database, title, 60);
      database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
      return sample;
    });
    const query = { state: "unread", folderId: folder.id, limit: 100 } as const;
    const initial = database.articles.listArticlePage(1, query);
    const displaced = initial.articles[98];
    const source = feeds.find((item) => item.feed.id === displaced?.feedId);
    if (!source || !displaced) throw new Error("Missing feed at the page boundary");
    const page = await context.newPage();
    try {
      const connected = page.waitForResponse(/\/api\/refresh\/events/);
      await page.goto(`${origin}folders/${folder.id}/unread`);
      await connected;
      await expectLoadedCount(page, 100);
      await deliverArticle(source, "Next edition");
      await expectLoadedCount(page, 101);
      expect(
        (
          await context.request.patch(`/api/articles/${displaced.id}/state`, {
            data: { isRead: true },
          })
        ).ok(),
      ).toBe(true);
      await expectLoadedCount(page, 100);
      await bottom(page);
      await expectLoadedCount(page, 120);
    } finally {
      await page.close();
    }
  });

  it("keeps loaded unread articles when newer ones arrive in another delivery", async () => {
    const { context, database, expect, holdResponse, origin } = getReader();
    const sample = seedReaderBacklog(database, "Pushed past the first page", 150);
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    try {
      const connected = page.waitForResponse((response) =>
        response.url().includes("/api/refresh/events"),
      );
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page
        .locator('.reading-workspace[aria-busy="false"] .virtual-article-row')
        .first()
        .waitFor();
      await connected;
      await expectLoadedCount(page, 100);

      const neighbor = database.articles.listArticlePage(1, {
        feedId: sample.feed.id,
        state: "unread",
        limit: 100,
      }).articles[98];
      if (!neighbor) throw new Error("Missing penultimate article");
      database.feeds.updateFeed(1, sample.feed.id, { paused: false });
      database.ingestion.completeRefresh(sample.sourceId, {
        ...sample.refresh,
        parsed: {
          title: sample.feed.title,
          siteUrl: null,
          articles: [1, 2].map((n) => ({
            externalId: `newer-article-${n}`,
            title: `Newer delivered article ${n}`,
            url: null,
            author: null,
            publishedAt: new Date(Date.UTC(2026, 8, 23)).toISOString(),
            summary: "Delivered after the page loaded.",
            imageUrl: null,
            feedContentHtml: "<p>Delivered after the page loaded.</p>",
          })),
        },
      });
      expect(
        (
          await context.request.patch(`/api/feeds/${sample.feed.id}`, {
            data: { title: "Pushed past the first page, renamed" },
          })
        ).status(),
      ).toBe(200);
      await page
        .getByRole("heading", { name: "Pushed past the first page, renamed" })
        .first()
        .waitFor();
      await expectLoadedCount(page, 102);

      // Both rows are still on screen and now also on the next server page.
      // One save preceded the request. A read and another save happen in flight.
      database.articles.updateArticleState(1, neighbor.id, { isSaved: true });
      const delayed = holdResponse(/\/api\/articles\?cursor=/);
      await bottom(page);
      expect(await delayed.ready).toBe(200);
      const read = page.waitForResponse(`/api/articles/${neighbor.id}/state`);
      await page
        .getByRole("button", { name: `Mark ${neighbor.title} as read`, exact: true })
        .click();
      expect((await read).ok()).toBe(true);
      const title = "Pushed past the first page 0099";
      const save = page.getByRole("button", { name: `Save ${title}`, exact: true });
      const saved = page.waitForResponse(/\/api\/articles\/\d+\/state$/);
      await save.click();
      expect((await saved).ok()).toBe(true);
      delayed.release();
      await expectLoadedCount(page, 152);
      await page
        .getByRole("button", { name: `Mark ${neighbor.title} as unread`, exact: true })
        .waitFor();
      for (const savedTitle of [title, neighbor.title]) {
        await page
          .getByRole("button", { name: `Remove ${savedTitle} from Saved`, exact: true })
          .waitFor();
      }
    } finally {
      await page.close();
    }
  });

  it("updates the other tab while keeping the current list in place after a read", async () => {
    const { context, database, expect } = getReader();
    const sample = seedReaderBacklog(database, "Read in this tab", 3);
    const page = await openFeed(context, sample.feed.id);
    const other = await openFeed(context, sample.feed.id);
    const [first] = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "all",
    }).articles;
    if (!first) throw new Error("The sync fixture has no articles");
    try {
      const reloads: string[] = [];
      page.on("request", (request) => {
        if (/\/api\/(bootstrap|articles\?)/.test(request.url())) reloads.push(request.url());
      });
      await page.getByRole("button", { name: `Mark ${first.title} as read`, exact: true }).click();
      for (const tab of [page, other]) {
        await tab
          .getByRole("button", { name: `Mark ${first.title} as unread`, exact: true })
          .waitFor();
      }
      expect(database.articles.getArticle(1, first.id)?.isRead).toBe(true);
      expect(reloads).toEqual([]);
    } finally {
      await Promise.all([page.close(), other.close()]);
    }
  });

  it("recovers a change missed between two live connections", async () => {
    const { context, database, server } = getReader();
    const { feed } = seedReaderBacklog(database, "Before disconnect", 2);
    const stream = Promise.withResolvers<ServerResponse>();
    server.app.server.on("request", (request, response) => {
      if (request.url?.startsWith("/api/refresh/events?")) stream.resolve(response);
    });
    const page = await openFeed(context, feed.id);
    try {
      const offline = page.waitForResponse("**/api/bootstrap");
      const reconnected = page.waitForResponse("**/api/refresh/events?*");
      (await stream.promise).end();
      await (await offline).finished();
      database.feeds.updateFeed(1, feed.id, { title: "Changed offline" });
      await reconnected;
      await page.getByRole("heading", { name: "Changed offline" }).first().waitFor();
    } finally {
      await page.close();
    }
  }, 15_000);

  it("keeps receiving changes after the event stream is briefly unavailable", async () => {
    const { context, database, expect, origin } = getReader();
    const sample = seedReaderBacklog(database, "Before the outage", 2);
    const device = await otherDevice();
    const page = await device.newPage();
    page.setDefaultTimeout(5000);
    const subscribe = Promise.withResolvers<void>();
    await page.route(/\/api\/refresh\/events/, async (route) => {
      await subscribe.promise;
      await route.continue();
    });
    try {
      const unavailable = page.waitForResponse(
        (response) => response.url().includes("/api/refresh/events") && response.status() >= 500,
      );
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page
        .locator('.reading-workspace[aria-busy="false"] .virtual-article-row')
        .first()
        .waitFor();
      // A returning reader needs to renew the session. A read-only library
      // makes the first stream request fail on the server with an HTTP error.
      database.connection.exec(`
        UPDATE sessions SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day');
        PRAGMA query_only = ON;
      `);
      try {
        subscribe.resolve();
        await unavailable;
      } finally {
        database.connection.pragma("query_only = OFF");
      }
      const reconnected = page.waitForResponse(
        (response) => response.url().includes("/api/refresh/events") && response.status() === 200,
        { timeout: 15_000 },
      );
      await reconnected;
      expect(
        (
          await context.request.patch(`/api/feeds/${sample.feed.id}`, {
            data: { title: "After the outage" },
          })
        ).status(),
      ).toBe(200);
      await page.getByRole("heading", { name: "After the outage" }).first().waitFor();
    } finally {
      subscribe.resolve();
      await page.close();
      await device.close();
    }
  }, 30_000);

  it("keeps a device preference chosen in another tab", async () => {
    const { context, database, expect, origin } = getReader();
    const sample = seedReaderBacklog(database, "Preferences in two tabs", 2);
    const settings = await context.newPage();
    const reader = await openFeed(context, sample.feed.id);
    const theme = (page: Page) =>
      page.evaluate(() => document.documentElement.dataset.theme ?? null);
    try {
      settings.setDefaultTimeout(5000);
      await settings.goto(`${origin}settings`);
      await settings.locator(".settings-page").waitFor();
      const initial = await theme(reader);
      const chosen = initial === "light" ? "Dark" : "Light";
      await settings.getByRole("button", { name: chosen, exact: true }).click();
      await expect.poll(() => theme(reader)).toBe(chosen.toLowerCase());

      await reader.getByRole("button", { name: "Grouped view", exact: true }).click();
      await expect.poll(() => theme(settings)).toBe(chosen.toLowerCase());
      const next = await openFeed(context, sample.feed.id);
      try {
        expect(await theme(next)).toBe(chosen.toLowerCase());
        await next.locator(".reading-workspace.mode-grouped").waitFor();
      } finally {
        await next.close();
      }
    } finally {
      await settings.close();
      await reader.close();
    }
  });

  it("moves an Expanded account to Magazine and keeps its filters and appearance", async () => {
    const { backlog, expect, origin } = getReader();
    const device = await otherDevice();
    const page = await openFeed(device, backlog.feed.id);
    try {
      const prefix = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) => key.endsWith("-show-unread-counts"));
        if (!key) throw new Error("Missing account preferences");
        const prefix = key.slice(0, -"show-unread-counts".length);
        localStorage.setItem(`${prefix}reading-mode`, "expanded");
        localStorage.setItem(`${prefix}theme`, "light");
        localStorage.setItem(`${prefix}color-palette-light`, "sand");
        localStorage.setItem(`${prefix}article-filter-expanded`, "unread");
        localStorage.setItem(`${prefix}article-filter-magazine`, "all");
        localStorage.setItem(`${prefix}article-filter-grouped`, "unread");
        return prefix;
      });
      await page.goto(origin);
      await page.getByRole("button", { name: "Magazine view", pressed: true }).waitFor();
      await page.getByRole("button", { name: "All articles", pressed: true }).waitFor();
      expect(
        await page.evaluate(
          (prefix) => [
            localStorage.getItem(`${prefix}reading-mode`),
            localStorage.getItem(`${prefix}article-filter-expanded`),
          ],
          prefix,
        ),
      ).toEqual(["magazine", null]);
      await page.keyboard.press("2");
      await page.getByRole("button", { name: /Unread/, pressed: true }).waitFor();
      await page.reload();
      await page.getByRole("button", { name: "Grouped view", pressed: true }).waitFor();
      expect(await page.locator("html").getAttribute("data-palette")).toBe("sand");
    } finally {
      await device.close();
    }
  });

  it("starts Grouped on All articles and remembers each view's filter across visits", async () => {
    const { database, expect, origin } = getReader();
    const sample = seedReaderBacklog(database, "Filter choices", 3);
    const [first] = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "all",
    }).articles;
    if (!first) throw new Error("Missing first story");
    database.articles.updateArticleState(1, first.id, { isRead: true });
    const device = await otherDevice();
    const page = await device.newPage();
    page.setDefaultTimeout(5000);
    const feed = `${origin}feeds/${sample.feed.id}`;
    const story = page.getByRole("button", { name: `Open ${first.title}`, exact: true });
    try {
      await page.goto(`${feed}/unread`);
      await page.getByRole("button", { name: "Grouped view", exact: true }).click();
      await page.waitForURL(`${feed}/all`);
      await story.waitFor();
      await page.keyboard.press("1");
      await page.locator(".mode-magazine").waitFor();
      expect(page.url()).toBe(`${feed}/unread`);
      await story.waitFor({ state: "detached" });
      await page.keyboard.press("2");
      await story.waitFor();
      await page.getByRole("button", { name: "2 Unread", exact: true }).click();
      await page.waitForURL(`${feed}/unread`);
      await story.waitFor({ state: "detached" });
      await page.keyboard.press("1");
      await page.locator(".mode-magazine").waitFor();
      await page.getByRole("button", { name: "All articles", exact: true }).click();
      await story.waitFor();
      await page.keyboard.press("2");
      await page.waitForURL(`${feed}/unread`);
      await story.waitFor({ state: "detached" });
      await page.goto(origin);
      await page.waitForURL("**/articles/unread");
      await page.getByRole("button", { name: "Grouped view", pressed: true }).waitFor();
      await page.keyboard.press("1");
      await page.waitForURL("**/articles/all");
      await page.goto(origin);
      await page.waitForURL("**/articles/all");
      await page.goto(`${feed}/unread`);
      await page.getByRole("button", { name: "2 Unread", pressed: true }).waitFor();
    } finally {
      await device.close();
    }
  });

  it("opens all saved stories from a grouped feed without mixing in unsaved stories", async () => {
    const { database, expect } = getReader();
    const { feed } = seedReaderBacklog(database, "Saved issues", 4);
    const { articles } = database.articles.listArticlePage(1, { feedId: feed.id, state: "all" });
    const saved = articles.slice(1);
    for (const article of saved) {
      database.articles.updateArticleState(1, article.id, { isSaved: true });
    }
    const device = await otherDevice();
    const page = await device.newPage();
    page.setDefaultTimeout(5000);
    try {
      await page.goto("/articles/saved?q=Saved+issues");
      await page.getByRole("button", { name: "Grouped view", exact: true }).click();
      const headlines = () => page.locator(".mode-grouped .article-list-title").allTextContents();
      await expect.poll(headlines).toHaveLength(2);
      await page.getByRole("heading", { name: feed.title }).getByRole("button").click();
      await expect
        .poll(async () => (await headlines()).sort())
        .toEqual(saved.map((article) => article.title));
    } finally {
      await device.close();
    }
  });

  it("keeps the newest two stories together after a delivery and opens the complete feed", async () => {
    const { context, database, expect, origin } = getReader();
    const folder = database.folders.createFolder(1, { name: "Reading stack" });
    const first = seedReaderBacklog(database, "Journal", 4);
    const second = seedReaderBacklog(database, "Dispatch", 3);
    for (const { feed } of [first, second]) {
      database.feeds.updateFeed(1, feed.id, { folderId: folder.id });
    }
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const headlines = () => page.locator(".mode-grouped .article-list-title").allTextContents();
    try {
      const connected = page.waitForResponse((response) =>
        response.url().includes("/api/refresh/events"),
      );
      await page.goto(`${origin}folders/${folder.id}/all`);
      await page.getByRole("button", { name: "Grouped view", exact: true }).click();
      await connected;
      await expect
        .poll(headlines)
        .toEqual(["Dispatch 0000", "Dispatch 0001", "Journal 0000", "Journal 0001"]);

      await page.getByRole("button", { name: "Open Dispatch 0000", exact: true }).click();
      await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
      await page.goBack();
      await page.getByRole("heading", { name: "Dispatch" }).waitFor();
      const renamed = await context.request.patch(`/api/feeds/${second.feed.id}`, {
        data: { title: "News desk" },
      });
      expect(renamed.status()).toBe(200);
      await page.getByRole("heading", { name: "News desk", exact: true }).waitFor();

      database.feeds.updateFeed(1, first.feed.id, { paused: false });
      const [issue] = first.articles;
      if (!issue) throw new Error("Missing journal issue");
      database.ingestion.completeRefresh(first.sourceId, {
        ...first.refresh,
        parsed: {
          title: first.feed.title,
          siteUrl: null,
          articles: [
            {
              ...issue,
              externalId: "latest",
              url: "https://example.test/journal/latest",
              title: "Latest issue",
              publishedAt: new Date(Date.UTC(2026, 8, 23)).toISOString(),
            },
          ],
        },
      });
      const response = await context.request.patch(`/api/feeds/${first.feed.id}`, {
        data: { title: "New Journal" },
      });
      expect(response.status()).toBe(200);
      await expect
        .poll(headlines)
        .toEqual(["Latest issue", "Journal 0000", "Dispatch 0000", "Dispatch 0001"]);
      await page.getByRole("heading", { name: "New Journal" }).getByRole("button").click();
      await page.waitForURL(`**/feeds/${first.feed.id}/all`);
      await expect.poll(headlines).toEqual(["Latest issue", ...first.articles.map((a) => a.title)]);
    } finally {
      await page.close();
    }
  });
});
