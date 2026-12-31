import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { AuthService } from "../../src/server/features/auth/service.js";
import { seedCommitGroups, seedReaderBacklog } from "../helpers/reader-backlog.js";
import {
  bottom,
  browser,
  context,
  database,
  desktopAppPath,
  holdResponse,
  open,
  origin,
  readerApi,
  settle,
} from "./reader-browser-fixture.js";

async function expectStoryHeading(page: Page, name: string) {
  const heading = page.getByRole("heading", { name });
  await expect.poll(() => heading.isVisible()).toBe(true);
}

async function setGrouping(page: Page, enabled: boolean) {
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByRole("tab", { name: "Reading", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Group related articles" });
  expect(await toggle.isChecked()).toBe(!enabled);
  await toggle.press("Space");
  await expect.poll(() => toggle.isChecked()).toBe(enabled);
}

async function markOlder(page: Page) {
  await page.getByRole("button", { name: "Mark older articles as read", exact: true }).click();
  await page.getByRole("menuitem", { name: "Older than a day", exact: true }).click();
}

async function confirmOlderRead(page: Page, accept: boolean): Promise<string> {
  const dialog = page.waitForEvent("dialog").then(async (prompt) => {
    const message = prompt.message();
    await (accept ? prompt.accept() : prompt.dismiss());
    return message;
  });
  const [message] = await Promise.all([dialog, markOlder(page)]);
  return message;
}

describe(`${desktopAppPath ? "desktop" : "browser"} virtual reading with a populated database`, () => {
  it.skipIf(Boolean(desktopAppPath))(
    "opens feed management from an empty All articles queue",
    async () => {
      const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
      const reader = await auth.register("empty-reader", "reader-password");
      if (!reader) throw new Error("Could not create the empty reader account");
      const emptyContext = await browser.newContext({
        baseURL: origin,
        viewport: { width: 390, height: 844 },
      });
      try {
        const login = await emptyContext.request.post("/api/auth/login", {
          data: { username: "empty-reader", password: "reader-password" },
        });
        expect(login.status()).toBe(200);
        database.feeds.createFeed(reader.user.id, {
          title: "Empty subscription",
          feedUrl: "https://example.test/empty.xml",
          paused: true,
        });
        const response = await emptyContext.request.get("/api/articles?state=all");
        expect(response.status()).toBe(200);
        expect((await response.json()).articles).toEqual([]);

        const page = await emptyContext.newPage();
        page.setDefaultTimeout(5000);
        await page.goto("/articles/all");
        const empty = page.locator(".empty-state");
        await empty.getByRole("heading", { name: "No articles in this view" }).waitFor();
        await empty.getByRole("button", { name: "Manage feeds", exact: true }).click();
        await page.waitForURL(`${origin}feeds`);
        await page.getByRole("heading", { name: "Manage feeds", exact: true }).waitFor();
        await page
          .getByRole("list", { name: "Subscriptions", exact: true })
          .getByText("Empty subscription", { exact: true })
          .waitFor();
      } finally {
        await emptyContext.close();
      }
    },
  );

  it.each(["feed", "folder"] as const)(
    "broadens an empty All articles queue for a %s",
    async (scope) => {
      const { feed } = seedReaderBacklog(database, `Empty ${scope} subscription`, 0);
      const folder = database.folders.createFolder(1, { name: `Empty ${scope} group` });
      database.feeds.updateFeed(1, feed.id, { folderId: folder.id });
      const scopePath = scope === "feed" ? `feeds/${feed.id}` : `folders/${folder.id}`;
      const page = await open("magazine");
      try {
        await page.goto(`${origin}${scopePath}/saved`);
        const empty = page.locator(".empty-state");
        await empty.getByRole("button", { name: "Show all articles", exact: true }).click();
        await page.waitForURL(`${origin}${scopePath}/all`);
        await page.locator('.reading-workspace[aria-busy="false"]').waitFor();
        await empty
          .getByRole("button", { name: "Show articles from all feeds", exact: true })
          .click();
        await page.waitForURL(`${origin}articles/all`);
        await page
          .getByRole("button", { name: "Open Virtualization backlog 0000", exact: true })
          .waitFor();
      } finally {
        await page.close();
      }
    },
  );

  it("keeps a read article open after refreshing its unread reader context", async () => {
    const sample = seedReaderBacklog(database, "Refreshed unread article", 3);
    const page = await open("magazine");
    const selected = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "unread",
    }).articles[1];
    if (!selected) throw new Error("The refresh fixture has no article");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page.getByRole("button", { name: `Open ${selected.title}`, exact: true }).click();
      await expect.poll(() => database.articles.getArticle(1, selected.id)?.isRead).toBe(true);
      const anchoredPage = desktopAppPath
        ? readerApi.get(
            `/api/articles?feedId=${sample.feed.id}&state=unread&anchorId=${selected.id}`,
          )
        : page.waitForResponse((response) => response.url().includes(`anchorId=${selected.id}`));
      await page.reload();
      const response = await anchoredPage;
      expect(response.status()).toBe(200);
      const anchored = await response.json();
      expect(anchored.articles[anchored.anchorIndex]).toMatchObject({
        id: selected.id,
        isRead: true,
      });
      await page.locator('.reading-workspace[aria-busy="false"]').waitFor();
      await settle(page);
      await expect
        .poll(() => page.locator(".article-swipe-layer.is-active h2").allTextContents())
        .toEqual([`${selected.title} (opens in a new tab)`]);
      await page.getByRole("button", { name: "Back to articles", exact: true }).click();
      await expect.poll(() => page.locator(".article-open-button").count()).toBe(2);
      expect(await page.locator(".article-open-button").allTextContents()).not.toContain(
        `Open ${selected.title}`,
      );
    } finally {
      await page.close();
    }
  });

  it("keeps excluded cached read articles out when loading the next unread page", async () => {
    const sample = seedReaderBacklog(database, "Cached unread pagination", 105);
    const page = await open("magazine");
    const {
      articles: [selected],
      nextCursor,
    } = database.articles.listArticlePage(1, {
      feedId: sample.feed.id,
      state: "unread",
      limit: 100,
    });
    if (!selected || !nextCursor) throw new Error("The pagination fixture needs two pages");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page.getByRole("button", { name: `Open ${selected.title}`, exact: true }).waitFor();
      await page.getByRole("button", { name: "All articles", exact: true }).click();
      await page
        .getByRole("button", { name: `Mark ${selected.title} as read`, exact: true })
        .click();
      await expect.poll(() => database.articles.getArticle(1, selected.id)?.isRead).toBe(true);
      await page.getByRole("button", { name: /104 Unread/ }).click();
      await page.getByRole("button", { name: /104 Unread/, pressed: true }).waitFor();
      await page
        .getByRole("button", { name: `Open ${sample.feed.title} 0001`, exact: true })
        .waitFor();
      expect(await page.locator(".article-open-button").allTextContents()).not.toContain(
        `Open ${selected.title}`,
      );
      const last = page.getByRole("button", {
        name: `Open ${sample.feed.title} 0104`,
        exact: true,
      });
      const [response] = await Promise.all([
        desktopAppPath
          ? readerApi.get(`/api/articles?cursor=${encodeURIComponent(nextCursor)}`)
          : page.waitForResponse((response) => response.url().includes("cursor=")),
        // Follow the end as the virtual list measures rows and appends the next page.
        expect
          .poll(
            async () => {
              await bottom(page);
              return last.isVisible();
            },
            { timeout: 5000 },
          )
          .toBe(true),
      ]);
      expect(response.status()).toBe(200);
      const result = await response.json();
      expect(result.articles.map((article: { id: number }) => article.id)).not.toContain(
        selected.id,
      );
      expect(await page.locator(".article-open-button").allTextContents()).not.toContain(
        `Open ${selected.title}`,
      );
    } finally {
      await page.close();
    }
  });

  it("shows newly matching articles when returning to cached Unread and Saved lists", async () => {
    const { feed } = seedReaderBacklog(database, "Returning to Unread", 3);
    const [first, second] = database.articles.listArticlePage(1, {
      feedId: feed.id,
      state: "all",
    }).articles;
    if (!first || !second) throw new Error("Missing articles");
    database.articles.updateArticleState(1, first.id, { isSaved: true, isRead: true });
    const page = await open("magazine");
    const saved = page.getByRole("button", { name: /^Saved / }).first();
    const titles = () => page.locator(".article-open-button").allTextContents();
    try {
      await page.goto(`${origin}feeds/${feed.id}/unread`);
      await expect.poll(titles).toHaveLength(2);
      expect(await titles()).not.toContain(`Open ${first.title}`);
      await saved.click();
      await page.getByRole("button", { name: `Mark ${first.title} as unread` }).click();
      await expect.poll(() => database.articles.getArticle(1, first.id)?.isRead).toBe(false);
      await page.locator(`.feed-nav-item[data-management-feed-id="${feed.id}"]`).click();
      await expect.poll(titles).toHaveLength(3);
      expect((await titles())[0]).toBe(`Open ${first.title}`);
      await page.getByRole("button", { name: `Save ${second.title}` }).click();
      await expect.poll(() => database.articles.getArticle(1, second.id)?.isSaved).toBe(true);
      await saved.click();
      await page.waitForURL(`${origin}articles/saved`);
      await expect
        .poll(async () => (await titles()).slice(0, 2))
        .toEqual([`Open ${second.title}`, `Open ${first.title}`]);
    } finally {
      await page.close();
    }
  });

  it.each(["folder", "feed"] as const)(
    "excludes a newly read article when revisiting a cached unread %s",
    async (scope) => {
      const sample = seedReaderBacklog(database, `Unread ${scope}`, 3);
      const folder = database.folders.createFolder(1, { name: `Unread ${scope} folder` });
      database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
      const page = await open("magazine");
      const scopePath =
        scope === "folder" ? `folders/${folder.id}/unread` : `feeds/${sample.feed.id}/unread`;
      const selected = database.articles.listArticlePage(1, {
        feedId: sample.feed.id,
        state: "unread",
      }).articles[1];
      if (!selected) throw new Error("The unread fixture has no article");
      const rows = () => page.locator(".article-open-button").allTextContents();
      try {
        await page.goto(`${origin}${scopePath}`);
        await expect.poll(rows).toHaveLength(3);
        await page.locator(".quick-links .nav-item").first().click();
        await page.getByRole("button", { name: `Open ${selected.title}`, exact: true }).click();
        await expect.poll(() => database.articles.getArticle(1, selected.id)?.isRead).toBe(true);
        await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
        // The live API excludes the read article; a cached list must agree immediately.
        const response = await readerApi.get(
          `/api/articles?state=unread&${scope}Id=${scope === "folder" ? folder.id : sample.feed.id}`,
        );
        expect(response.status()).toBe(200);
        const result = await response.json();
        expect(result.articles.map((article: { id: number }) => article.id)).not.toContain(
          selected.id,
        );
        await page
          .locator(
            scope === "folder"
              ? `button[data-management-folder-id="${folder.id}"]`
              : `.feed-nav-item[data-management-feed-id="${sample.feed.id}"]`,
          )
          .click();
        await page.waitForURL(`${origin}${scopePath}`);
        await page
          .locator('.reading-workspace[aria-busy="false"] .article-open-button')
          .first()
          .waitFor();
        expect(await rows()).not.toContain(`Open ${selected.title}`);
        expect(await rows()).toHaveLength(2);
      } finally {
        await page.close();
      }
    },
  );

  it("reorders the open feed immediately and restores its folder order on reset", async () => {
    const sample = seedReaderBacklog(database, "Order override", 3);
    const folder = database.folders.createFolder(1, {
      name: "Chronological",
      sortDirection: "oldest",
    });
    database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
    const page = await open("magazine");
    const firstTitle = () => page.locator(".virtual-article-row").first().textContent();
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await expect.poll(firstTitle).toContain(sample.articles.at(-1)?.title);
      await page.getByRole("button", { name: "Manage Order override", exact: true }).click();
      await page.getByRole("menuitem", { name: "Feed settings", exact: true }).click();
      const order = page.getByRole("combobox", { name: "Direction", exact: true });
      await order.click();
      await page.getByRole("option", { name: "Newest first", exact: true }).click();
      await expect.poll(firstTitle).toContain(sample.articles[0]?.title);
      await order.click();
      await page
        .getByRole("option", { name: "Use folder direction (Oldest first)", exact: true })
        .click();
      await expect.poll(firstTitle).toContain(sample.articles.at(-1)?.title);
    } finally {
      await page.close();
    }
  });

  it.each(["rename", "pause"] as const)(
    "keeps read articles in the unread queue after a feed %s",
    async (action) => {
      const sample = seedReaderBacklog(database, `Metadata ${action}`, 3);
      database.feeds.updateFeed(1, sample.feed.id, { paused: false });
      const page = await open("magazine");
      const titles = () => page.locator(".article-list-title").allTextContents();
      try {
        await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
        await expect.poll(() => page.locator(".article-open-button").count()).toBe(3);
        const original = await titles();
        await page.locator(".list-read-button").first().click();
        await expect.poll(() => database.feeds.getFeed(1, sample.feed.id)?.unreadCount).toBe(2);
        await expect.poll(titles).toEqual(original);
        await page
          .getByRole("button", { name: `Manage ${sample.feed.title}`, exact: true })
          .click();
        if (action === "rename") {
          await page.getByRole("menuitem", { name: "Rename feed", exact: true }).click();
          await page.getByRole("textbox", { name: "Feed name" }).fill("Renamed metadata feed");
          await page.getByRole("button", { name: "Save name", exact: true }).click();
          await page
            .getByRole("dialog", { name: "Rename feed", exact: true })
            .waitFor({ state: "hidden" });
          expect(database.feeds.getFeed(1, sample.feed.id)?.title).toBe("Renamed metadata feed");
        } else {
          await page.getByRole("menuitem", { name: "Feed settings", exact: true }).click();
          await page.getByRole("button", { name: "Pause feed", exact: true }).click();
          await page.getByRole("button", { name: "Resume feed", exact: true }).waitFor();
          expect(database.feeds.getFeed(1, sample.feed.id)?.paused).toBe(true);
          await page.getByRole("button", { name: "Close", exact: true }).click();
          await page.getByRole("dialog").waitFor({ state: "hidden" });
        }
        await expect.poll(titles).toEqual(original);
      } finally {
        await page.close();
      }
    },
  );

  it.each(["feed", "folder"] as const)(
    "marks older unread articles across every page of a %s",
    async (scope) => {
      const sample = seedReaderBacklog(database, `Bulk read ${scope}`, 105);
      const outside = seedReaderBacklog(database, `Outside bulk read ${scope}`, 1);
      database.connection
        .prepare(
          "UPDATE articles SET published_at = '2000-01-01T00:00:00.000Z' WHERE source_id IN (?, ?)",
        )
        .run(sample.sourceId, outside.sourceId);
      const parent = database.folders.createFolder(1, { name: "Bulk read parent" });
      const child = database.folders.createFolder(1, {
        name: "Bulk read child",
        parentId: parent.id,
      });
      database.feeds.updateFeed(1, sample.feed.id, { folderId: child.id });
      const scopeId = scope === "feed" ? sample.feed.id : parent.id;
      const page = await open("magazine");
      try {
        // Chromium can discard the response body during navigation. Check the
        // actual page request against the live API, then wait for its first row.
        const firstPage = desktopAppPath
          ? `/api/articles?state=unread&${scope}Id=${scopeId}&limit=100`
          : page
              .waitForRequest((request) => {
                const { pathname, searchParams } = new URL(request.url());
                return (
                  pathname === "/api/articles" && searchParams.get(`${scope}Id`) === String(scopeId)
                );
              })
              .then((request) => request.url());
        await page.goto(`${origin}${scope}s/${scopeId}/unread`);
        const response = await readerApi.get(await firstPage);
        const initial = await response.json();
        expect(initial.articles).toHaveLength(100);
        expect(initial.nextCursor).toBeTruthy();
        await page
          .getByRole("button", { name: `Open ${initial.articles[0].title}`, exact: true })
          .waitFor();
        const message = await confirmOlderRead(page, true);
        expect(message).toBe("Mark 105 articles as read?");
        await page.getByText("Marked 105 articles as read", { exact: true }).waitFor();
        await page.getByText("No unread articles", { exact: true }).waitFor();
        expect(database.feeds.getFeed(1, sample.feed.id)?.unreadCount).toBe(0);
        expect(database.feeds.getFeed(1, outside.feed.id)?.unreadCount).toBe(1);
      } finally {
        await page.close();
      }
    },
  );

  it("keeps an overlong search editable and submits it after correction", async () => {
    const page = await open("magazine");
    try {
      await page.getByRole("button", { name: "Search articles", exact: true }).click();
      const search = page.getByRole("searchbox", { name: "Search articles" });
      const error = page.getByText("Use 300 characters or fewer.", { exact: true });
      const validQuery = "x".repeat(300);
      const invalidQuery = `${validQuery}x`;
      const attemptedSearches: string[] = [];
      page.on("request", (request) => {
        const { pathname, searchParams } = new URL(request.url());
        const query = searchParams.get("search");
        if (pathname === "/api/articles" && query !== null) attemptedSearches.push(query);
      });

      await search.fill(invalidQuery);
      await search.press("Enter");
      await error.waitFor();
      expect(await search.inputValue()).toBe(invalidQuery);
      expect(await search.getAttribute("aria-invalid")).toBe("true");

      await search.press("Backspace");
      expect(await search.inputValue()).toBe(validQuery);
      await error.waitFor({ state: "hidden" });
      const [response] = await Promise.all([
        page.waitForResponse((response) => {
          const { pathname, searchParams } = new URL(response.url());
          return pathname === "/api/articles" && searchParams.get("search") === validQuery;
        }),
        search.press("Enter"),
      ]);
      expect(response.status()).toBe(200);
      expect(attemptedSearches).toEqual([validQuery]);
    } finally {
      await page.close();
    }
  });

  it("confirms only the unread search matches older than the cutoff", async () => {
    const sample = seedReaderBacklog(database, "Filtered bulk read", 3);
    const titles = ["Target old", "Unrelated old", "Target recent"];
    database.feeds.completeSourceRefresh(sample.sourceId, {
      ...sample.refresh,
      parsed: {
        title: sample.feed.title,
        siteUrl: null,
        articles: sample.articles.map((article, index) => ({
          ...article,
          title: titles[index] ?? article.title,
          publishedAt: new Date(Date.now() - (index === 2 ? 0 : 172_800_000)).toISOString(),
        })),
      },
    });
    const page = await open("magazine");
    const path = `${origin}feeds/${sample.feed.id}/all`;
    const readTitles = () =>
      database.articles
        .listArticlePage(1, { feedId: sample.feed.id, state: "read" })
        .articles.map(({ title }) => title);
    try {
      await page.goto(`${path}?q=absent`);
      await page.getByText("No articles match “absent”", { exact: true }).waitFor();
      await markOlder(page);
      const feedback = await page
        .getByText(/^(No matching unread articles|Marked \d+ articles? as read)$/)
        .textContent();
      expect({ feedback, read: readTitles() }).toEqual({
        feedback: "No matching unread articles",
        read: [],
      });

      await page.goto(`${path}?q=target`);
      await page.getByRole("button", { name: "Open Target old", exact: true }).waitFor();
      expect(await confirmOlderRead(page, false)).toBe("Mark 1 article as read?");
      expect(readTitles()).toEqual([]);
      expect(await confirmOlderRead(page, true)).toBe("Mark 1 article as read?");
      await page.getByText("Marked 1 article as read", { exact: true }).waitFor();
      expect(readTitles()).toEqual(["Target old"]);
    } finally {
      await page.close();
    }
  });

  it("uses the chosen feed direction when returning to a cached X thread with grouping off", async () => {
    const { feed } = seedReaderBacklog(
      database,
      "Timeline",
      [3, 2, 1].map((id) => ({
        url: `https://x.com/writer/status/${id}`,
        xPostKind: "post" as const,
        title: "",
        summary: `Post ${id}`,
      })),
    );
    const page = await open("magazine");
    const titles = () => page.locator(".article-list-title").allInnerTexts();
    try {
      await page.goto(`${origin}feeds/${feed.id}/unread`);
      await expect.poll(titles).toEqual(["Post 1", "Post 2", "Post 3"]);
      await setGrouping(page, false);
      await page
        .getByRole("button", { name: /^Saved / })
        .first()
        .click();
      await page.getByRole("heading", { name: "Saved", exact: true }).waitFor();
      await page.locator(`.feed-nav-item[data-management-feed-id="${feed.id}"]`).click();
      await expect.poll(titles).toEqual(["Post 3", "Post 2", "Post 1"]);
      await page.reload();
      await expect.poll(titles).toEqual(["Post 3", "Post 2", "Post 1"]);
    } finally {
      await page.close();
      database.settings.updateSettings(1, { groupRelatedArticles: true });
    }
  });

  it("stops skipping groups as soon as grouping is turned off, even during a queue reload", async () => {
    const feed = seedCommitGroups(database, [4]);
    const page = await open("magazine");
    const unread = () => database.feeds.getFeed(1, feed.id)?.unreadCount;
    try {
      await page.goto(`${origin}feeds/${feed.id}/unread`);
      await expectStoryHeading(page, "4 commits");
      await page.keyboard.press("j");
      const group = page.getByRole("navigation", { name: "In this group" });
      await group.getByText("1 of 4 commits").waitFor();
      await expect.poll(unread).toBe(3);
      const save = holdResponse("/api/settings");
      await setGrouping(page, false);
      expect(await save.ready).toBe(200);
      const reload = holdResponse(/^\/api\/articles\?/);
      await page.goBack();
      await page.goBack();
      await page.getByRole("heading", { name: /Changes 0000/ }).waitFor();
      expect(await group.count()).toBe(0);
      await page.keyboard.press("Shift+j");
      save.release();
      await reload.ready;
      expect(await group.count()).toBe(0);
      await page.keyboard.press("Shift+j");
      reload.release();
      await page.keyboard.press("j");
      await page.getByRole("heading", { name: /Changes 0001/ }).waitFor();
      await expect.poll(unread).toBe(2);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Open Changes 0002" }).waitFor();
      expect(await page.getByRole("button", { name: "Mark group as read" }).count()).toBe(0);
      await setGrouping(page, true);
      await page.locator(`.feed-nav-item[data-management-feed-id="${feed.id}"]`).click();
      await expectStoryHeading(page, "2 commits");
      expect(unread()).toBe(2);
    } finally {
      await page.close();
    }
  });

  it("keeps every video's complete title in the queue and when jumping within a group", async () => {
    const titles = ["Court 1", "Court 2", "Court 3"].map(
      (court) => `${court} | Open | Polish Squash Tour Open - Legionowo`,
    );
    const sample = seedReaderBacklog(
      database,
      "Squash",
      titles.map((title) => ({
        title,
        media: {
          type: "video" as const,
          provider: "youtube" as const,
          embedUrl: `${origin}player`,
          thumbnailUrl: `${origin}delayed-image.svg`,
          viewCount: null,
        },
      })),
    );
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await expectStoryHeading(page, "3 videos");
      expect(await page.locator(".article-list-title").allInnerTexts()).toEqual(titles);
      await page.getByRole("button", { name: `Open ${titles[1]}` }).click();
      const group = page.getByRole("navigation", { name: "In this group" });
      await group.getByText("2 of 3 videos").waitFor();
      await expect.poll(() => database.feeds.getFeed(1, sample.feed.id)?.unreadCount).toBe(2);
      await page.reload();
      await group.getByText("2 of 3 videos").waitFor();
      expect(await group.getByRole("listitem").allInnerTexts()).toEqual(titles);
      await group.getByRole("button", { name: /Court 3/ }).press("Enter");
      await group.getByText("3 of 3 videos").waitFor();
      expect(await group.locator('[aria-current="true"]').innerText()).toBe(titles[2]);
      await expect
        .poll(() =>
          page
            .getByRole("heading", { name: /Court 3/ })
            .evaluate((node) => document.activeElement === node),
        )
        .toBe(true);
      await expect
        .poll(() =>
          database.articles
            .listArticlePage(1, { state: "unread", feedId: sample.feed.id })
            .articles.map((article) => article.title),
        )
        .toEqual([titles[0]]);
      await page.keyboard.press("k");
      await group.getByText("2 of 3 videos").waitFor();
      expect(await group.locator('[aria-current="true"]').innerText()).toBe(titles[1]);
    } finally {
      await page.close();
    }
  });

  it("previews a long X thread across pages and skips beyond the visible posts", async () => {
    const posts = Array.from({ length: 117 }, (_, i) => `Update ${i + 1}`);
    const sample = seedReaderBacklog(database, "Thread", [
      ...posts
        .map((summary, index) => ({
          url: `https://x.com/writer/status/${index + 1}`,
          xPostKind: "post" as const,
          title: "",
          summary,
        }))
        .reverse(),
      { title: "Next story" },
    ]);
    const unread = () =>
      database.articles
        .listArticlePage(1, { state: "unread", feedId: sample.feed.id })
        .articles.map((article) => article.title || article.summary);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await expect
        .poll(() => page.locator(".article-list-title").first().innerText())
        .toBe(posts[0]);
      await page.getByRole("button", { name: "Open Update 1", exact: true }).click();
      const group = page.getByRole("navigation", { name: "In this group" });
      const previews = () => group.getByRole("listitem").allInnerTexts();
      await group.getByRole("button", { name: "Skip 116 posts" }).waitFor();
      expect(await previews()).toEqual(posts.slice(0, 3));
      await group.getByRole("button", { name: "1 of 117 posts" }).press("Enter");
      expect(await previews()).toEqual(posts);
      await expect.poll(unread).toEqual([...posts.slice(1), "Next story"]);
      await group.getByRole("button", { name: "Update 107" }).click();
      await group.getByText("107 of 117 posts").waitFor();
      expect(await previews()).toEqual(posts.slice(105, 108));
      await expect.poll(() => unread().length).toBe(116);
      // On reload, the first post is read. The open one stays in the queue.
      await page.reload();
      await group.getByText("106 of 116 posts").waitFor();
      await group.getByRole("button", { name: "Skip 10 posts" }).waitFor();
      await page.keyboard.press("Shift+j");
      await page.getByRole("heading", { name: /Next story/ }).waitFor();
      await expect.poll(unread).toEqual(posts.slice(1, 106));
      await page.keyboard.press("k");
      await group.getByText("116 of 116 posts").waitFor();
      expect(await previews()).toEqual(posts.slice(-3));
    } finally {
      await page.close();
    }
  });

  it("finishes a split group without loading unrelated stories and skips once per keypress", async () => {
    const feed = seedCommitGroups(database, [101, 2, 2]);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${feed.id}/unread`);
      await expectStoryHeading(page, "101 commits");
      expect(await page.locator(".virtual-article-row").first().getAttribute("aria-setsize")).toBe(
        "101",
      );
      await page.keyboard.press("j");
      await page.getByRole("button", { name: "Skip 100 commits" }).waitFor();
      await page.keyboard.down("Shift");
      await page.keyboard.down("j");
      const current = page.getByRole("heading", { name: /Changes 0101/ });
      await expect
        .poll(() => current.evaluate((heading) => document.activeElement === heading))
        .toBe(true);
      await page.keyboard.down("j");
      await page.keyboard.up("j");
      await page.keyboard.up("Shift");
      await page.keyboard.press("k");
      await page.getByRole("heading", { name: /Changes 0100/ }).waitFor();
      await expect.poll(() => database.feeds.getFeed(1, feed.id)?.unreadCount).toBe(3);
    } finally {
      await page.close();
    }
  });

  it("marks only the rest of the group as read when skipping and still allows going back", async () => {
    const titles = [
      "Improve scrolling",
      "Update the icons",
      "Add keyboard help",
      "Fix a crash",
      "Refine menus",
      "Update translations",
      "Add a shortcut",
      "Review the release",
    ];
    const sample = seedReaderBacklog(database, "Project updates", [
      ...titles.map((title, index) => ({
        title,
        url: `https://github.com/example/project/commit/abc${index}`,
      })),
      { title: "Release notes" },
    ]);
    const remaining = () =>
      database.articles
        .listArticlePage(1, {
          state: "unread",
          feedId: sample.feed.id,
        })
        .articles.map((article) => article.title);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      const active = page.locator(".article-swipe-layer.is-active h2");
      for (const title of titles) {
        await page.getByRole("button", { name: `Open ${title}`, exact: true }).waitFor();
      }
      await page.getByRole("button", { name: "Save Update the icons" }).click();
      await expect
        .poll(() =>
          database.articles
            .listArticlePage(1, {
              state: "saved",
              feedId: sample.feed.id,
            })
            .articles.map((article) => article.title),
        )
        .toEqual(["Update the icons"]);
      await page.getByRole("button", { name: "Open Improve scrolling" }).click();
      await page.keyboard.press("j");
      await active.filter({ hasText: "Update the icons" }).waitFor();
      await page.getByRole("button", { name: "Previous article (K)" }).click();
      await active.filter({ hasText: "Improve scrolling" }).waitFor();
      await page.getByRole("button", { name: "Next article (J)" }).click();
      await active.filter({ hasText: "Update the icons" }).waitFor();
      const group = page.getByRole("navigation", { name: "In this group" });
      await expect.poll(() => group.getByRole("listitem").allInnerTexts()).toEqual(titles);
      expect(await group.getByText("2 of 8 commits").isVisible()).toBe(true);
      expect(await group.locator('[aria-current="true"]').innerText()).toBe(titles[1]);
      await group.getByRole("button", { name: "Skip 6 commits" }).waitFor();
      await group.getByRole("button", { name: "Update translations" }).click();
      await group.getByText("6 of 8 commits").waitFor();
      await page.keyboard.press("Shift+j");
      await active.filter({ hasText: "Release notes" }).waitFor();
      await expect.poll(remaining).toEqual(titles.slice(2, 5));
      await page.keyboard.press("k");
      await active.filter({ hasText: "Review the release" }).waitFor();
      await page.keyboard.press("ArrowLeft");
      await active.filter({ hasText: "Add a shortcut" }).waitFor();
      await expect.poll(remaining).toEqual(titles.slice(2, 5));
      await page.keyboard.press("Escape");
      await expect
        .poll(() =>
          page
            .getByRole("button", { name: "Open Add keyboard help" })
            .evaluate((button) => document.activeElement === button),
        )
        .toBe(true);
      await page.reload();
      await page.getByRole("button", { name: "Open Add keyboard help" }).click();
      await group.getByRole("button", { name: "Skip 2 commits" }).click();
      await page.waitForURL(`${origin}feeds/${sample.feed.id}/unread`);
      await expect.poll(remaining).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("expands related headlines without reading them and opens the complete grouped feed", async () => {
    const folder = database.folders.createFolder(1, { name: "Development" });
    const sample = seedReaderBacklog(database, "Project previews", [
      ...[1, 2, 3].map((i) => ({ url: `https://github.com/example/project/commit/change${i}` })),
      {},
      {},
    ]);
    database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
    const [lead, member, last, next, extra] = sample.articles.map((item) => item.title);
    const page = await open("grouped");
    const titles = () => page.locator(".article-list-title").allTextContents();
    const remaining = () => database.feeds.getFeed(1, sample.feed.id)?.unreadCount;
    try {
      await page.goto(`${origin}folders/${folder.id}/unread`);
      await expect.poll(titles).toEqual([lead, next]);
      const toggle = page.getByRole("button", { name: /2 related commits/ });
      await toggle.press("Enter");
      await expect.poll(titles).toEqual([lead, member, last, next]);
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      await toggle.click();
      await expect.poll(titles).toEqual([lead, next]);
      expect(remaining()).toBe(5);
      await page.getByRole("heading", { name: sample.feed.title }).getByRole("button").click();
      await expect.poll(titles).toEqual([lead, member, last, next, extra]);
      await page.getByRole("heading", { name: "3 commits" }).waitFor();
      await page.goBack();
      await expect.poll(titles).toEqual([lead, next]);
      await toggle.click();
      await page.getByRole("button", { name: `Open ${member}` }).press("Enter");
      const group = page.getByRole("navigation", { name: "In this group" });
      await group.getByText("2 of 3 commits").waitFor();
      await expect.poll(remaining).toBe(4);
      await page.keyboard.press("Shift+j");
      await expect
        .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
        .toContain(next);
      await expect.poll(remaining).toBe(2);
      await page.keyboard.press("Escape");
      await expect.poll(titles).toEqual([lead, extra]);
    } finally {
      await page.close();
    }
  });

  it.each(["magazine", "grouped"] as const)(
    "keeps a group together across pages and marks only its members as read in %s",
    async (mode) => {
      const name = `Project history in ${mode}`;
      const sample = seedReaderBacklog(
        database,
        name,
        Array.from({ length: 105 }, (_, i) =>
          i >= 98 && i < 104 ? { url: `https://github.com/example/project/commit/abc${i}` } : {},
        ),
      );
      const remaining = () => database.feeds.getFeed(1, sample.feed.id)?.unreadCount;
      const page = await open(mode);
      try {
        await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
        await page.getByRole("button", { name: `Open ${name} 0000` }).waitFor();
        await bottom(page);
        const markGroup = page.getByRole("button", { name: "Mark group as read" });
        await expectStoryHeading(page, "6 commits");
        await markGroup.press("Enter");
        await expect.poll(remaining).toBe(99);
        expect(
          await page
            .getByRole("button", { name: "All read" })
            .evaluate((button) => button === document.activeElement),
        ).toBe(true);
        await page.getByRole("button", { name: `Mark ${name} 0104 as read` }).waitFor();
        await page
          .getByRole("button", { name: "Mark loaded articles as read", exact: true })
          .click();
        await expect.poll(remaining).toBe(0);
      } finally {
        await page.close();
      }
    },
  );

  it("marks only the loaded articles as read after scrolling past a thousand", async () => {
    const sample = seedReaderBacklog(database, "Long reading session", 1101);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page.getByRole("button", { name: "Open Long reading session 0000" }).waitFor();
      const row = page.locator(".virtual-article-row").first();
      for (let count = 200; count <= 1100; count += 100) {
        await bottom(page);
        await page.locator(`.virtual-article-row[aria-setsize="${count}"]`).first().waitFor();
      }
      await page.getByRole("button", { name: "Mark loaded articles as read", exact: true }).click();
      await expect.poll(() => database.feeds.getFeed(1, sample.feed.id)?.unreadCount).toBe(1);
      expect(await row.getAttribute("aria-setsize")).toBe("1100");
      const remaining = database.articles.listArticlePage(1, {
        state: "unread",
        feedId: sample.feed.id,
      });
      expect(remaining.articles.map((article) => article.title)).toEqual([
        "Long reading session 1100",
      ]);
    } finally {
      await page.close();
    }
  }, 20000);

  it("removes older articles from the unread queue after a bulk read without reloading", async () => {
    const sample = seedReaderBacklog(database, "Bulk read queue", 3);
    database.feeds.completeSourceRefresh(sample.sourceId, {
      ...sample.refresh,
      parsed: {
        title: sample.feed.title,
        siteUrl: null,
        articles: sample.articles.map((article, index) => ({
          ...article,
          publishedAt: new Date(Date.now() - (index + 2) * 86_400_000).toISOString(),
        })),
      },
    });
    const page = await open("magazine");
    try {
      await page.setViewportSize({ width: 621, height: 900 });
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page
        .getByRole("button", { name: `Open ${sample.articles[0]?.title}`, exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "Mark loaded articles as read", exact: true })
        .waitFor();
      expect(await confirmOlderRead(page, true)).toBe("Mark 3 articles as read?");
      await expect.poll(() => database.feeds.getFeed(1, sample.feed.id)?.unreadCount).toBe(0);
      await page.getByText("No unread articles", { exact: true }).waitFor();
      expect(await page.locator(".virtual-article-row").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it.each([
    [320, "touch"],
    [320, "keyboard"],
    [620, "touch"],
    [620, "keyboard"],
  ] as const)("bulk marks articles from Reader options at %i px with %s", async (width, input) => {
    const sample = seedReaderBacklog(database, `Mobile bulk read ${width} ${input}`, 3);
    database.feeds.completeSourceRefresh(sample.sourceId, {
      ...sample.refresh,
      parsed: {
        title: sample.feed.title,
        siteUrl: null,
        articles: sample.articles.map((article, index) => ({
          ...article,
          publishedAt: new Date(
            Date.now() - (index === 2 ? 8 : index + 2) * 86_400_000,
          ).toISOString(),
        })),
      },
    });
    const mobileContext = await browser.newContext({
      baseURL: origin,
      storageState: await context.storageState(),
      viewport: { width, height: 640 },
      hasTouch: input === "touch",
      isMobile: true,
    });
    const page = await mobileContext.newPage();
    page.setDefaultTimeout(3000);
    const options = page.getByRole("button", { name: "Reader options", exact: true });
    const older = page.getByRole("menuitem", { name: "Mark older articles as read", exact: true });
    const loaded = page.getByRole("menuitem", {
      name: "Mark loaded articles as read",
      exact: true,
    });
    const week = page.getByRole("menuitem", { name: "Older than a week", exact: true });
    const ageRequest = Promise.withResolvers<void>();
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page.getByRole("button", { name: `Open ${sample.articles[0]?.title}` }).waitFor();
      if (input === "touch") {
        await options.tap();
        await older.tap();
      } else {
        await page.getByRole("button", { name: "Search articles", exact: true }).focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        await older.waitFor();
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowRight");
      }
      await week.waitFor();
      expect(await page.getByRole("menuitem", { name: /^Older than / }).allTextContents()).toEqual([
        "Older than a day",
        "Older than two days",
        "Older than three days",
        "Older than a week",
        "Older than two weeks",
      ]);
      const confirmation = page.waitForEvent("dialog").then(async (dialog) => {
        const message = dialog.message();
        await dialog.accept();
        return message;
      });
      if (input === "touch") {
        await page.route(
          "**/api/articles/mark-read",
          async (route) => {
            await ageRequest.promise;
            await route.continue();
          },
          { times: 1 },
        );
        await week.tap();
        await options.tap();
        await loaded.waitFor();
        expect(await loaded.isDisabled()).toBe(true);
        expect(await older.isDisabled()).toBe(true);
        await options.tap();
        ageRequest.resolve();
      } else {
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("Enter");
      }
      expect(await confirmation).toBe("Mark 1 article as read?");
      await page.getByRole("button", { name: `Open ${sample.articles[2]?.title}` }).waitFor({
        state: "hidden",
      });
      const unreadTitles = () =>
        database.articles
          .listArticlePage(1, { feedId: sample.feed.id, state: "unread" })
          .articles.map((article) => article.title);
      expect(unreadTitles()).toEqual(sample.articles.slice(0, 2).map((article) => article.title));

      if (input === "touch") {
        await options.tap();
        await loaded.tap();
      } else {
        await page.keyboard.press("Enter");
        await expect.poll(() => loaded.isEnabled(), { timeout: 3000 }).toBe(true);
        await page.keyboard.press("End");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("Enter");
      }
      await page.getByText("Marked 2 articles as read", { exact: true }).waitFor();
      await expect.poll(unreadTitles).toEqual([]);
    } finally {
      ageRequest.resolve();
      await mobileContext.close();
    }
  });

  it("shows inherited reading preferences as the selected parent changes", async () => {
    const parent = database.folders.createFolder(1, {
      name: "Weekly reading",
      sortDirection: "oldest",
    });
    const child = database.folders.createFolder(1, { name: "Weekend", parentId: parent.id });
    const folder = database.folders.createFolder(1, { name: "Reading list" });
    const page = await open("magazine");
    try {
      await page.getByRole("button", { name: `Manage ${folder.name}`, exact: true }).click();
      await page.getByRole("menuitem", { name: "Folder settings", exact: true }).click();
      const field = (name: string) => page.getByRole("combobox", { name, exact: true });
      const ordering = field("Ordering");
      const direction = field("Direction");
      expect(await ordering.textContent()).toContain("Use account default (Balanced)");
      expect(await direction.textContent()).toContain("Use account default (Newest first)");
      await field("Parent folder").click();
      await page
        .getByRole("option", { name: `${parent.name} / ${child.name}`, exact: true })
        .click();
      expect(await ordering.textContent()).toContain("Use parent folder (Balanced)");
      expect(await direction.textContent()).toContain("Use parent folder (Oldest first)");
      await field("Parent folder").click();
      await page.getByRole("option", { name: "No parent", exact: true }).click();
      expect(await direction.textContent()).toContain("Use account default (Newest first)");
    } finally {
      await page.close();
    }
  });

  it("balances the open folder after changing the account default in Reading settings", async () => {
    database.settings.updateSettings(1, { ordering: "chronological" });
    const folder = database.folders.createFolder(1, { name: "Balanced reading" });
    const quiet = seedReaderBacklog(database, "Occasional posts", 1);
    const busy = seedReaderBacklog(database, "Frequent posts", 3);
    for (const { feed } of [quiet, busy]) {
      database.feeds.updateFeed(1, feed.id, { folderId: folder.id });
    }
    database.connection
      .prepare("UPDATE articles SET published_at = ? WHERE source_id = ?")
      .run("2026-09-10T12:00:00.000Z", quiet.sourceId);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}folders/${folder.id}/all`);
      const second = () => page.locator(".virtual-article-row").nth(1).textContent();
      await expect.poll(second).toContain(busy.articles[1]?.title);
      await page.getByRole("button", { name: /^Settings/ }).click();
      await page.getByRole("tab", { name: "Reading", exact: true }).click();
      await page.getByRole("combobox", { name: /^Ordering/ }).click();
      await page.getByRole("option", { name: "Balanced", exact: true }).click();
      await expect.poll(() => database.settings.getSettings(1).ordering).toBe("balanced");
      await page.getByText(folder.name, { exact: true }).click();
      await expect.poll(second).toContain(quiet.articles[0]?.title);
    } finally {
      await page.close();
      database.settings.updateSettings(1, { ordering: "balanced" });
    }
  });

  it.each(["normal save", "overlapping update"])(
    "applies a saved folder order without reloading: %s",
    async (scenario) => {
      const sample = seedReaderBacklog(database, `Sorted queue ${scenario}`, 3);
      const folder = database.folders.createFolder(1, {
        name: `Sort review ${scenario}`,
        sortDirection: "oldest",
      });
      database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
      const page = await open("magazine");
      const firstTitle = () => page.locator(".virtual-article-row").first().textContent();
      let releaseArticles = () => {};
      try {
        await page.goto(`${origin}folders/${folder.id}/all`);
        await expect.poll(firstTitle).toContain(sample.articles.at(-1)?.title);
        if (scenario === "overlapping update") {
          let folderSaved = false;
          page.on("response", (response) => {
            if (
              response.request().method() === "PATCH" &&
              response.url() === `${origin}api/folders/${folder.id}`
            )
              folderSaved = true;
          });
          const articlesReady = new Promise<void>((resolve) => {
            releaseArticles = resolve;
          });
          let interrupted = false;
          await page.route(/\/api\/articles\?/, async (route) => {
            // A startup refresh must not consume the interruption intended for Save folder.
            if (!folderSaved) {
              await route.continue();
              return;
            }
            if (!interrupted) {
              interrupted = true;
              // A real server notification replaces the reload started by Save folder.
              const response = await context.request.patch(`/api/feeds/${sample.feed.id}`, {
                data: { title: "Concurrent rename" },
              });
              expect(response.ok()).toBe(true);
            }
            await articlesReady;
            await route.continue();
          });
        }
        await page.getByRole("button", { name: `Manage ${folder.name}`, exact: true }).click();
        await page.getByRole("menuitem", { name: "Folder settings", exact: true }).click();
        await page.getByRole("combobox", { name: "Direction", exact: true }).click();
        await page.getByRole("option", { name: "Newest first", exact: true }).click();
        await page.getByRole("button", { name: "Save folder", exact: true }).click();
        await expect
          .poll(() => database.folders.getFolder(1, folder.id)?.sortDirection)
          .toBe("newest");
        await page
          .getByRole("dialog", { name: "Folder settings", exact: true })
          .waitFor({ state: "hidden" });
        if (scenario === "overlapping update")
          expect(await firstTitle()).toContain(sample.articles.at(-1)?.title);
        releaseArticles();
        await expect.poll(firstTitle).toContain(sample.articles[0]?.title);
      } finally {
        releaseArticles();
        await page.close();
      }
    },
  );
});
