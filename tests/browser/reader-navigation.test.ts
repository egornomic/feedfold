import { describe, expect, it } from "vitest";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import {
  anchor,
  backlog,
  bottom,
  database,
  desktopAppPath,
  open,
  origin,
  readerApi,
  settle,
  surface,
} from "./reader-browser-fixture.js";

describe(`${desktopAppPath ? "desktop" : "browser"} virtual reading with a populated database`, () => {
  it("cancels a jump without changing article search and opens the selected unread queue on confirmation", async () => {
    const parent = database.folders.createFolder(1, { name: "Journals" });
    const child = database.folders.createFolder(1, { name: "Design", parentId: parent.id });
    const { feed } = seedReaderBacklog(database, "Interface Notes", 3);
    database.feeds.updateFeed(1, feed.id, { folderId: child.id });
    const page = await open("magazine");
    try {
      const search = page.getByRole("searchbox", { name: "Search articles" });
      await page.keyboard.press("Control+f");
      await search.fill("missing headline");
      await search.press("Enter");
      await page.getByRole("heading", { name: /No articles match/ }).waitFor();
      const before = page.url();
      await search.focus();
      const jump = page.getByRole("combobox", { name: "Feed or folder name" });
      await page.keyboard.press("Control+k");
      await jump.waitFor();
      await expect.poll(() => jump.evaluate((el) => el === document.activeElement)).toBe(true);
      await page.keyboard.type("unmatched");
      await page.getByText("No feeds or folders found").waitFor();
      await page.keyboard.press("Enter");
      expect(page.url()).toBe(before);
      await page.keyboard.press("Escape");
      await jump.waitFor({ state: "hidden" });
      expect(page.url()).toBe(before);
      expect(await search.inputValue()).toBe("missing headline");
      await expect.poll(() => search.evaluate((el) => el === document.activeElement)).toBe(true);

      await page.keyboard.press("Meta+k");
      await jump.waitFor();
      expect(await jump.inputValue()).toBe("");
      await jump.fill("journals notes");
      await page
        .getByRole("option", { name: /Interface Notes.*Journals \/ Design.*3 unread/ })
        .waitFor();
      await page.keyboard.press("Enter");
      await page.waitForURL(`**/feeds/${feed.id}/unread`);
      await page.getByRole("heading", { name: feed.title, exact: true }).waitFor();
      await expect.poll(() => page.locator(".article-open-button").count()).toBe(3);
      expect(await search.isVisible()).toBe(false);
      await expect
        .poll(() => page.getByRole("main").evaluate((el) => el === document.activeElement))
        .toBe(true);
      expect(await page.getByRole("button", { name: "Collapse Journals" }).isVisible()).toBe(true);
      await page.getByRole("button", { name: /Jump to/ }).click();
      const recent = page.getByRole("group", { name: "Recent" });
      await recent.getByRole("option", { name: /Interface Notes/ }).waitFor();
      await jump.fill("design");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
      await page.waitForURL(`**/folders/${child.id}/unread`);
    } finally {
      await page.close();
    }
  });

  it.skipIf(Boolean(desktopAppPath))(
    "opens a subscription from the mobile drawer and dismisses both panels",
    async () => {
      const page = await open("magazine");
      try {
        await page.setViewportSize({ width: 320, height: 700 });
        await page.getByRole("button", { name: "Open navigation", exact: true }).click();
        await page.getByRole("button", { name: /Jump to/ }).click();
        await page.getByRole("option", { name: /Other queue/ }).click();
        await page.getByRole("heading", { name: "Other queue", exact: true }).waitFor();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        expect(new URL(page.url()).pathname).toMatch(/^\/feeds\/\d+\/unread$/);
      } finally {
        await page.close();
      }
    },
  );

  it.skipIf(Boolean(desktopAppPath))(
    "keeps keyboard focus in the mobile navigation drawer",
    async () => {
      const page = await open("magazine");
      try {
        await page.setViewportSize({ width: 320, height: 800 });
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

        const article = page.locator(".article-open-button").first();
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

        const logout = drawer.getByRole("button", { name: "Log out virtual-reader" });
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
        await expect.poll(() => new URL(page.url()).pathname).toBe(`/feeds/${backlog.feed.id}/all`);
        await expect.poll(() => isFocused(article)).toBe(true);
      } finally {
        await page.close();
      }
    },
  );

  it.each([
    { width: 1280, state: "all", openKey: "Enter" },
    { width: 320, state: "unread", openKey: "Space" },
  ])(
    "moves keyboard focus between the $state queue and reader at $width px",
    async ({ width, state, openKey }) => {
      const sample = seedReaderBacklog(database, `Keyboard focus ${width}`, 90);
      const page = await open("magazine");
      const queuePath = `/feeds/${sample.feed.id}/${state}`;
      const queueApi = `/api/articles?feedId=${sample.feed.id}&state=${state}&limit=100`;
      try {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${origin}${queuePath}`);
        await page.locator(".article-open-button").first().waitFor();
        await surface(page).evaluate((element) => {
          element.scrollTop = 4000;
        });
        await settle(page);
        const { id } = await anchor(page);
        const response = await readerApi.get(queueApi);
        expect(response.ok()).toBe(true);
        const { articles } = (await response.json()) as {
          articles: { id: number; title: string }[];
        };
        const index = articles.findIndex((article) => String(article.id) === id);
        expect(index).toBeGreaterThan(10);
        const opened = articles[index];
        const returnTarget = articles[index + (state === "unread" ? 1 : 0)];
        if (!opened || !returnTarget) throw new Error("Missing focus test articles");

        const heading = page.locator(".article-swipe-layer.is-active h2");
        const openButton = (title: string) =>
          page.getByRole("button", { name: `Open ${title}`, exact: true });
        await openButton(opened.title).focus();
        await page.keyboard.press(openKey);
        await heading.waitFor();
        expect(await heading.textContent()).toContain(opened.title);
        await expect
          .poll(() => heading.evaluate((node) => node.matches(":focus-visible")))
          .toBe(true);

        await expect
          .poll(async () => {
            const response = await readerApi.get(queueApi);
            if (!response.ok()) return false;
            const { articles } = (await response.json()) as {
              articles: { id: number; isRead: boolean }[];
            };
            const article = articles.find(({ id }) => id === opened.id);
            return state === "unread" ? article === undefined : article?.isRead;
          })
          .toBe(true);

        const back = page.getByRole("button", { name: "Back to articles", exact: true });
        for (
          let i = 0;
          i < 12 && !(await back.evaluate((node) => node === document.activeElement));
          i++
        ) {
          await page.keyboard.press("Shift+Tab");
        }
        expect(await back.evaluate((node) => node === document.activeElement)).toBe(true);
        await page.keyboard.press("Enter");
        await expect.poll(() => new URL(page.url()).pathname).toBe(queuePath);
        await expect
          .poll(() =>
            openButton(returnTarget.title).evaluateAll((nodes) =>
              nodes.some((node) => node.matches(":focus-visible")),
            ),
          )
          .toBe(true);
        await page.keyboard.press("Tab");
        const nextStop =
          state === "unread"
            ? openButton(articles[index + 2]?.title ?? "")
            : page.getByRole("button", {
                name: `Mark ${returnTarget.title} as unread`,
                exact: true,
              });
        expect(await nextStop.evaluate((node) => node === document.activeElement)).toBe(true);
      } finally {
        await page.close();
      }
    },
  );

  it("returns from the final article when the queue refresh fails offline", async () => {
    const sample = seedReaderBacklog(database, "Offline queue completion", 1);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
      await page
        .getByRole("button", { name: `Open ${sample.feed.title} 0000`, exact: true })
        .click();
      await expect
        .poll(
          () =>
            database.articles.listArticlePage(1, { feedId: sample.feed.id, state: "unread" })
              .articles.length,
        )
        .toBe(0);
      await settle(page);
      const response = await readerApi.get(`/api/articles?feedId=${sample.feed.id}&state=unread`);
      expect(response.status()).toBe(200);
      expect((await response.json()).articles).toEqual([]);
      await page.context().setOffline(true);
      await page.keyboard.press("j");
      await expect
        .poll(() => new URL(page.url()).pathname, { timeout: 15_000 })
        .toBe(`/feeds/${sample.feed.id}/unread`);
      await expect.poll(() => page.locator(".article-swipe-layer.is-active").count()).toBe(0);
    } finally {
      await page.context().setOffline(false);
      await page.close();
    }
  }, 20_000);

  it.each(["keyboard", "button"] as const)(
    "keeps a newer article selection made by %s while the queue refresh is pending",
    async (input) => {
      const sample = seedReaderBacklog(database, `Pending selection ${input}`, 2);
      const page = await open("magazine");
      let release = () => {};
      try {
        await page.goto(`${origin}feeds/${sample.feed.id}/all`);
        await page.locator(".article-open-button").first().waitFor();
        for (const title of ["0000", "0001"]) {
          await page.keyboard.press("j");
          await expect
            .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
            .toContain(title);
          await settle(page);
        }
        await expect
          .poll(
            () =>
              database.articles.listArticlePage(1, { feedId: sample.feed.id, state: "unread" })
                .articles.length,
          )
          .toBe(0);
        await page.waitForTimeout(500);
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let requested = false;
        await page.route(/\/api\/articles\?/, async (route) => {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          requested = true;
          await held;
          await route.fulfill({ response });
        });
        await page.keyboard.press("j");
        await expect.poll(() => requested).toBe(true);
        if (input === "keyboard") await page.keyboard.press("k");
        else await page.getByRole("button", { name: "Previous article (K)" }).click();
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
          .toContain("0000");
        const completed = page.waitForResponse((response) =>
          response.url().includes("/api/articles?"),
        );
        release();
        await completed;
        await settle(page);
        expect(await page.locator(".article-swipe-layer.is-active h2").textContent()).toContain(
          "0000",
        );
      } finally {
        release();
        await page.close();
      }
    },
    20_000,
  );

  it("keeps the phone menu reachable while an unread confirmation is visible", async () => {
    const page = await open("magazine");
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".article-open-button").first().click();
      const more = page.getByRole("button", { name: "More article actions" });
      await more.waitFor();
      await page.keyboard.press("u");
      const confirmation = page.getByText("Article marked as unread", { exact: true });
      await confirmation.waitFor();
      const button = await more.boundingBox();
      if (!button) throw new Error("Missing menu button");
      await expect
        .poll(
          async () => {
            const bounds = await confirmation.boundingBox();
            return bounds ? bounds.y + bounds.height : Infinity;
          },
          { timeout: 1500 },
        )
        .toBeLessThanOrEqual(button.y);
      await more.click();
      await page.getByRole("menuitem", { name: /Mark as read/ }).waitFor();
    } finally {
      await page.close();
    }
  });

  it.each([1280, 390])(
    "crosses a page once and keeps shortcuts while the previous read is pending at %i px",
    async (width) => {
      const { feed } = seedReaderBacklog(database, `Delayed read ${width}`, 102);
      const page = await open("magazine");
      const next = Promise.withResolvers<void>();
      const read = Promise.withResolvers<void>();
      let requests = 0;
      try {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`${origin}feeds/${feed.id}/all`);
        await page.locator(".article-open-button").first().waitFor();
        await page.route(/\/api\/articles\?cursor=/, async (route) => {
          requests++;
          await next.promise;
          await route.continue();
        });
        const last = page.getByRole("button", { name: `Open ${feed.title} 0099`, exact: true });
        await expect
          .poll(async () => {
            await bottom(page);
            await settle(page);
            return last.isVisible();
          })
          .toBe(true);
        const write = /\/api\/articles\/(?:\d+\/state|mark-read)$/;
        await page.route(
          write,
          async (route) => {
            await read.promise;
            await route.continue();
          },
          { times: 1 },
        );
        await Promise.all([page.waitForRequest(write), last.click()]);
        const heading = page.locator(".article-swipe-layer.is-active h2");
        await heading.filter({ hasText: "0099" }).waitFor();
        await page.keyboard.press("j");
        next.resolve();
        await heading.filter({ hasText: "0100" }).waitFor();
        await page.keyboard.press("k");
        await heading.filter({ hasText: "0099" }).waitFor();
        await page.keyboard.press("j");
        await heading.filter({ hasText: "0100" }).waitFor();
        const id = Number(new URL(page.url()).pathname.split("/").at(-1));
        await page.keyboard.press("s");
        await page.keyboard.press("u");
        read.resolve();
        await expect
          .poll(() => database.articles.getArticle(1, id))
          .toMatchObject({
            isSaved: true,
            isRead: false,
          });
        if (width === 390) {
          await page.getByRole("button", { name: "More article actions" }).click();
          await page.getByRole("menuitem", { name: /Mark as read/ }).waitFor();
          await page.keyboard.press("Escape");
        } else {
          await page
            .getByRole("button", { name: "Mark as read (U)", exact: true })
            .first()
            .waitFor();
        }
        await expect
          .poll(() =>
            page.locator(".reader-action-bar .save-state-action").getAttribute("aria-pressed"),
          )
          .toBe("true");
        await page.keyboard.press("j");
        await heading.filter({ hasText: "0101" }).waitFor();
        expect(requests).toBe(1);
      } finally {
        next.resolve();
        read.resolve();
        await page.close();
      }
    },
  );

  it.each(["previous article", "article list"] as const)(
    "stays on the %s when a pending Next finishes loading a page",
    async (destination) => {
      const { feed } = seedReaderBacklog(database, `Delayed page ${destination}`, 101);
      const page = await open("magazine");
      const pending = Promise.withResolvers<void>();
      const nextPage = /\/api\/articles\?.*cursor=/;
      try {
        const list = `${origin}feeds/${feed.id}/all`;
        await page.goto(list);
        await page.locator(".article-open-button").first().waitFor();
        await page.route(nextPage, async (route) => {
          await pending.promise;
          await route.continue();
        });
        await bottom(page);
        await page.getByRole("button", { name: `Open ${feed.title} 0099`, exact: true }).click();
        const heading = page.locator(".article-swipe-layer.is-active h2");
        await heading.filter({ hasText: "0099" }).waitFor();
        await page.keyboard.press("j");
        if (destination === "previous article") {
          await page.keyboard.press("k");
          await heading.filter({ hasText: "0098" }).waitFor();
        } else {
          await page.keyboard.press("Escape");
          await page.waitForURL(list);
        }
        const chosen = page.url();
        const response = page.waitForResponse(nextPage);
        pending.resolve();
        const { articles } = await (await response).json();
        await settle(page);
        expect(page.url()).toBe(chosen);
        expect(database.articles.getArticle(1, articles[0].id)?.isRead).toBe(false);
      } finally {
        pending.resolve();
        await page.close();
      }
    },
  );

  it.skipIf(Boolean(desktopAppPath))(
    "continues from the current article after other lists evict its reading order",
    async () => {
      const { feed } = seedReaderBacklog(database, "Long session", 102);
      const page = await open("magazine");
      try {
        await page.goto(`${origin}feeds/${feed.id}/all`);
        await page.locator(".article-open-button").first().waitFor();
        // Another device opens enough queues to displace this one.
        for (let n = 0; n < 20; n++) {
          const other = await readerApi.get(
            `/api/articles?feedId=${feed.id}&state=unread&limit=2&anchorId=${n + 1}`,
          );
          expect(other.ok()).toBe(true);
        }
        const expired = page.waitForResponse((response) => response.status() === 410);
        await bottom(page);
        await page.getByRole("button", { name: "Open Long session 0099", exact: true }).click();
        await expired;
        const heading = page.locator(".article-swipe-layer.is-active h2");
        await heading.filter({ hasText: "0099" }).waitFor();
        await page.keyboard.press("j");
        await heading.filter({ hasText: "0100" }).waitFor();
        await page.keyboard.press("k");
        await heading.filter({ hasText: "0099" }).waitFor();
        expect(await page.getByText(/Could not load more articles/).count()).toBe(0);
      } finally {
        await page.close();
      }
    },
  );

  it.each(["pending", "complete", "unannounced", "left reader"] as const)(
    "continues reading new deliveries with a %s queue update",
    async (delivery) => {
      const sample = seedReaderBacklog(database, `Queue delivery ${delivery}`, 2);
      const page = await open("magazine");
      let release = () => {};
      try {
        await page.goto(`${origin}feeds/${sample.feed.id}/unread`);
        await page
          .getByRole("button", { name: `Open ${sample.feed.title} 0000`, exact: true })
          .click();
        await expect
          .poll(
            () =>
              database.bootstrap.getBootstrap(1).feeds.find((feed) => feed.id === sample.feed.id)
                ?.unreadCount,
          )
          .toBe(1);
        await page.keyboard.press("j");
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
          .toContain("0001");
        await expect
          .poll(
            () =>
              database.bootstrap.getBootstrap(1).feeds.find((feed) => feed.id === sample.feed.id)
                ?.unreadCount,
          )
          .toBe(0);
        await settle(page);
        const template = sample.articles[0];
        if (!template) throw new Error("The delivery fixture has no article");
        const delivered = [1, 2].map((index) => ({
          ...template,
          externalId: `delivered-${index}`,
          title: `Delivered article ${index} (${delivery})`,
          url: null,
          publishedAt: new Date(Date.UTC(2026, 9, 4, 12, 0, -index)).toISOString(),
        }));
        database.feeds.updateFeed(1, sample.feed.id, { paused: false });
        database.feeds.completeSourceRefresh(sample.sourceId, {
          ...sample.refresh,
          parsed: { title: sample.feed.title, siteUrl: null, articles: delivered },
        });
        database.feeds.updateFeed(1, sample.feed.id, { paused: true });
        const fresh = await readerApi.get(`/api/articles?feedId=${sample.feed.id}&state=unread`);
        expect(fresh.status()).toBe(200);
        expect(
          (await fresh.json()).articles.map((article: { title: string }) => article.title),
        ).toEqual(delivered.map((article) => article.title));
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let requested = false;
        await page.route(/\/api\/articles\?/, async (route) => {
          const response = await route.fetch();
          requested = true;
          await held;
          await route.fulfill({ response });
        });
        if (delivery !== "unannounced") {
          await page.evaluate(() => window.dispatchEvent(new Event("online")));
          await expect.poll(() => requested).toBe(true);
        }
        if (delivery === "complete") {
          release();
          await settle(page);
        }
        await page.keyboard.press("j");
        expect(new URL(page.url()).pathname).toMatch(/^\/articles\/\d+$/);
        if (delivery === "left reader") {
          await page.getByRole("button", { name: "Back to articles", exact: true }).click();
          await expect
            .poll(() => new URL(page.url()).pathname)
            .toBe(`/feeds/${sample.feed.id}/unread`);
          release();
          await settle(page);
          expect(new URL(page.url()).pathname).toBe(`/feeds/${sample.feed.id}/unread`);
          expect(await page.locator(".article-swipe-layer.is-active").count()).toBe(0);
          return;
        }
        release();
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
          .toContain("Delivered article 1");
        await page.keyboard.press("k");
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
          .toContain("0001");
        for (const title of ["Delivered article 1", "Delivered article 2"]) {
          await page.keyboard.press("j");
          await expect
            .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
            .toContain(title);
          await settle(page);
        }
        await page.keyboard.press("j");
        await expect
          .poll(() => new URL(page.url()).pathname)
          .toBe(`/feeds/${sample.feed.id}/unread`);
      } finally {
        release();
        await page.close();
      }
    },
  );

  it("shows a feed's articles after leaving a link to an article that could not load", async () => {
    const sample = seedReaderBacklog(database, "Unavailable link recovery", 3);
    const page = await open("magazine");
    try {
      await page.goto(`${origin}articles/999999999`);
      await page.getByRole("alert").waitFor();
      await page.locator(`.feed-nav-item[data-management-feed-id="${sample.feed.id}"]`).click();
      await page.getByRole("heading", { name: sample.feed.title, exact: true }).waitFor();
      await expect
        .poll(() => page.locator(".virtual-article-row").first().textContent())
        .toContain(sample.articles[0]?.title);
    } finally {
      await page.close();
    }
  });

  it("clears a shared article selection when navigating between its feed and folder", async () => {
    const sample = seedReaderBacklog(database, "Selection reset", 30);
    const folder = database.folders.createFolder(1, { name: "Selection reset folder" });
    database.feeds.updateFeed(1, sample.feed.id, { folderId: folder.id });
    const page = await open("magazine");
    try {
      await page.goto(`${origin}folders/${folder.id}/all`);
      await page.locator(".article-open-button").first().waitFor();
      await surface(page).evaluate((element) => {
        element.scrollTop = 1500;
      });
      await settle(page);
      const selected = await anchor(page);
      await page.locator(`[data-article-id="${selected.id}"] .article-open-button`).click();
      await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
      for (const scope of ["feed", "folder"] as const) {
        await page
          .locator(
            scope === "feed"
              ? `.feed-nav-item[data-management-feed-id="${sample.feed.id}"]`
              : `button[data-management-folder-id="${folder.id}"]`,
          )
          .click();
        await page
          .getByRole("heading", {
            name: scope === "feed" ? sample.feed.title : folder.name,
            exact: true,
          })
          .waitFor();
        await settle(page);
        expect(await page.locator(".article-list-item.is-active").count()).toBe(0);
        expect(await surface(page).evaluate((element) => element.scrollTop)).toBe(0);
        expect(await page.locator(".virtual-article-row").first().textContent()).toContain(
          sample.articles[0]?.title,
        );
      }
    } finally {
      await page.close();
    }
  });

  it("switches reading views with the number keys in selector order", async () => {
    const page = await open("magazine");
    try {
      for (const [key, view] of [
        ["2", "Grouped"],
        ["1", "Magazine"],
      ] as const) {
        await page.keyboard.press(key);
        await page.getByRole("button", { name: `${view} view`, pressed: true }).waitFor();
        await page
          .locator(`.reading-workspace.mode-${view.toLowerCase()}[aria-busy="false"]`)
          .waitFor();
      }
    } finally {
      await page.close();
    }
  });

  it("keeps the reader's place when returning to the grouped headlines", async () => {
    const page = await open("magazine");
    try {
      await page.keyboard.press("2");
      await page.locator(".mode-grouped .article-open-button").first().waitFor();
      await surface(page).evaluate((element) => {
        element.scrollTop = 2200;
      });
      await settle(page);
      const position = await anchor(page);
      const box = await surface(page).boundingBox();
      if (!box) throw new Error("Missing headline list");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
      await page.getByRole("button", { name: "Back to articles", exact: true }).click();
      await page.locator(".mode-grouped .article-list-title").first().waitFor();
      await settle(page);
      await expect.poll(() => anchor(page)).toEqual(position);
    } finally {
      await page.close();
    }
  });

  it("can switch to Grouped from an older story and follow the new order with the keyboard", async () => {
    const folder = database.folders.createFolder(1, { name: "Group navigation" });
    for (const name of ["Field notes", "Notebook"]) {
      const { feed } = seedReaderBacklog(database, name, 5);
      database.feeds.updateFeed(1, feed.id, { folderId: folder.id });
    }
    const page = await open("magazine");
    const titles = () => page.locator(".mode-grouped .article-list-title").allTextContents();
    const expected = ["Notebook 0000", "Notebook 0001", "Field notes 0000", "Field notes 0001"];
    try {
      await page.goto(`${origin}folders/${folder.id}/unread`);
      await page.getByRole("button", { name: "Open Notebook 0003", exact: true }).click();
      const title = page.locator(".article-swipe-layer.is-active h2");
      await title.waitFor();
      await page.keyboard.press("2");
      await page.locator(".mode-grouped .article-swipe-layer.is-active").waitFor();
      expect(await title.textContent()).toContain("Notebook 0003");
      await page.keyboard.press("Escape");
      await page.waitForURL(`**/folders/${folder.id}/all`);
      await expect.poll(titles).toEqual(expected);
      await page.reload();
      await expect.poll(titles).toEqual(expected);
      for (const headline of expected) {
        await page.keyboard.press("j");
        await expect.poll(() => title.textContent()).toContain(headline);
      }
      await page.getByRole("button", { name: "Mark as unread (U)" }).waitFor();
      await page.keyboard.press("j");
      await page.waitForURL(`**/folders/${folder.id}/all`);
      await expect.poll(titles).toEqual(expected);
    } finally {
      await page.close();
    }
  });

  it("fills the grouped unread list with the next story after reading one", async () => {
    const folder = database.folders.createFolder(1, { name: "Unread stack" });
    const { feed } = seedReaderBacklog(database, "Reports", 4);
    database.feeds.updateFeed(1, feed.id, { folderId: folder.id });
    const page = await open("magazine");
    const headlines = () => page.locator(".mode-grouped .article-list-title").allTextContents();
    try {
      await page.goto(`${origin}folders/${folder.id}/unread`);
      await page.getByRole("button", { name: "Grouped view", exact: true }).click();
      await page.getByRole("button", { name: "All articles", pressed: true }).waitFor();
      await page.getByRole("button", { name: "4 Unread", exact: true }).click();
      await page.waitForURL(`**/folders/${folder.id}/unread`);
      await expect.poll(headlines).toEqual(["Reports 0000", "Reports 0001"]);
      await page.getByRole("button", { name: "Open Reports 0000", exact: true }).click();
      await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
      await page.goBack();
      await expect.poll(headlines).toEqual(["Reports 0001", "Reports 0002"]);
    } finally {
      await page.close();
    }
  });

  it.each(["back button", "browser back"] as const)(
    "returns from an article to an unselected magazine at the top using %s",
    async (navigation) => {
      const page = await open("magazine");
      try {
        await surface(page).evaluate((element) => {
          element.scrollTop = 3500;
        });
        await settle(page);
        const selected = await anchor(page);
        await page.locator(`[data-article-id="${selected.id}"] .article-open-button`).click();
        await page.locator(".article-swipe-layer.is-active .article-content").waitFor();
        if (navigation === "browser back") await page.goBack();
        else await page.getByRole("button", { name: "Back to articles", exact: true }).click();
        await page.getByRole("heading", { name: backlog.feed.title, exact: true }).waitFor();
        await settle(page);
        expect(await page.locator(".article-list-item.is-active").count()).toBe(0);
        expect(await surface(page).evaluate((element) => element.scrollTop)).toBe(0);
        const first = database.articles.listArticlePage(1, {
          feedId: backlog.feed.id,
          state: "all",
        }).articles[0];
        await page.keyboard.press("j");
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").first().textContent())
          .toContain(first?.title);
      } finally {
        await page.close();
      }
    },
  );

  it("saves and marks the next article unread while the previous read is pending", async () => {
    const sample = seedReaderBacklog(database, "Queued shortcuts", 2);
    const page = await open("magazine");
    const pending = Promise.withResolvers<void>();
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.locator(".article-open-button").first().waitFor();
      await page.route(
        /\/api\/articles\/(?:\d+\/state|mark-read)$/,
        async (route) => {
          await pending.promise;
          await route.continue();
        },
        { times: 1 },
      );
      for (const article of sample.articles) {
        await page.keyboard.press("j");
        await page
          .locator(".article-swipe-layer.is-active h2")
          .filter({ hasText: article.title })
          .waitFor();
      }
      const id = Number(new URL(page.url()).pathname.split("/").at(-1));
      await page.keyboard.press("s");
      await page.keyboard.press("u");
      pending.resolve();
      await expect
        .poll(() => database.articles.getArticle(1, id))
        .toMatchObject({
          isSaved: true,
          isRead: false,
        });
    } finally {
      pending.resolve();
      await page.close();
    }
  });

  it("navigates beyond mounted grouped headlines and saves the open article", async () => {
    const sample = seedReaderBacklog(database, "Grouped navigation", 50);
    const page = await open("grouped");
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page.locator(".mode-grouped .article-open-button").first().waitFor();
      for (let i = 0; i <= 26; i++) {
        await page.keyboard.press("j");
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent())
          .toContain(String(i).padStart(4, "0"));
      }
      const active = page.locator(".article-swipe-layer.is-active");
      expect(
        await active.evaluate((element) => element.getBoundingClientRect().top),
      ).toBeGreaterThanOrEqual(0);
      const id = Number(new URL(page.url()).pathname.split("/").at(-1));
      await page.keyboard.press("s");
      await expect.poll(() => database.articles.getArticle(1, id)?.isSaved).toBe(true);
      await page.keyboard.press("u");
      await expect.poll(() => database.articles.getArticle(1, id)?.isRead).toBe(false);
      await page.keyboard.press("k");
      await active.locator("h2", { hasText: "0025" }).waitFor();
      await page.keyboard.press("j");
      await active.locator("h2", { hasText: "0026" }).waitFor();
      await expect
        .poll(() =>
          page.locator(".reader-action-bar .save-state-action").getAttribute("aria-pressed"),
        )
        .toBe("true");
    } finally {
      await page.close();
    }
  }, 20_000);

  it("returns to the unselected magazine top after keyboard navigation past a loaded page", async () => {
    const page = await open("magazine");
    try {
      await bottom(page);
      await settle(page);
      const row = page
        .locator(".virtual-article-row")
        .filter({ hasText: "Virtualization backlog 0099" });
      await row.locator(".article-open-button").click();
      for (const title of ["0100", "0101", "0102"]) {
        await page.keyboard.press("j");
        await expect
          .poll(() => page.locator(".article-swipe-layer.is-active h2").textContent(), {
            timeout: 5000,
          })
          .toContain(title);
      }
      await page.locator('.reading-workspace[aria-busy="false"]').waitFor();
      await page.getByRole("button", { name: "Back to articles", exact: true }).click();
      await page.locator(".article-list").waitFor();
      await settle(page);
      expect(await page.locator(".article-list-item.is-active").count()).toBe(0);
      expect(await surface(page).evaluate((element) => element.scrollTop)).toBe(0);
      expect(await page.locator(".virtual-article-row").first().textContent()).toContain("0000");
      expect(await page.locator(".virtual-article-row").count()).toBeLessThan(25);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("prepares neighboring articles and their images before the reader moves to them", async () => {
    const sample = seedReaderBacklog(database, "Prepared neighbors", 6, origin);
    for (const [index, { title }] of sample.articles.entries())
      database.connection
        .prepare("UPDATE articles SET feed_content_html = ? WHERE title = ?")
        .run(
          `<p>Prepared body ${index}.</p><img src="${origin}neighbor-image/${index}.svg"><p>${"Long body. ".repeat(400)}</p><img loading="lazy" src="${origin}neighbor-image/deferred-${index}.svg">`,
          title,
        );
    const page = await open("magazine");
    const requestedImages = new Set<string>();
    await page.route(/\/neighbor-image\//, async (route) => {
      requestedImages.add(new URL(route.request().url()).pathname);
      await route.fulfill({
        contentType: "image/svg+xml",
        body: "<svg xmlns='http://www.w3.org/2000/svg'/>",
      });
    });
    const shown = async (index: number) => {
      const layer = page.locator(".article-swipe-layer.is-active");
      await expect
        .poll(() => layer.locator(".article-content").textContent())
        .toContain(`Prepared body ${index}.`);
    };
    try {
      await page.goto(`${origin}feeds/${sample.feed.id}/all`);
      await page
        .getByRole("button", { name: `Open ${sample.feed.title} 0003`, exact: true })
        .click();
      await shown(3);
      await expect
        .poll(() => [...requestedImages])
        .toEqual(
          expect.arrayContaining([2, 3, 4, 5].map((index) => `/neighbor-image/${index}.svg`)),
        );
      // Images an unseen article defers until scrolled to are left for the reader to reach.
      expect([...requestedImages].filter((path) => /deferred-[245]/.test(path))).toEqual([]);
      // Article content requested from here on never arrives, so only prepared articles can show.
      await page.route(/\/api\/articles\/\d+$/, () => {});
      await page.keyboard.press("k");
      await shown(2);
      for (const index of [3, 4, 5]) {
        await page.keyboard.press("j");
        await shown(index);
      }
    } finally {
      await page.close();
    }
  }, 20_000);

  it("can jump to the last result in a long list and narrow it to one match", async () => {
    const feeds = Array.from({ length: 70 }, (_, i) =>
      database.feeds.createFeed(1, {
        title: `Bulletin ${i + 10}`,
        feedUrl: `https://example.test/bulletin/${i}.xml`,
        paused: true,
      }),
    );
    const page = await open("magazine");
    try {
      const field = page.getByRole("combobox", { name: "Feed or folder name" });
      await page.keyboard.press("Control+k");
      await field.fill("bulletin");
      await field.press("ArrowUp");
      await page.getByRole("option", { name: /Bulletin 79/ }).waitFor();
      await field.press("Enter");
      await page.waitForURL(`**/feeds/${feeds.at(-1)?.id}/unread`);
      await page.keyboard.press("Control+k");
      await field.fill("bulletin 37");
      await field.press("Enter");
      await page.waitForURL(`**/feeds/${feeds[27]?.id}/unread`);
    } finally {
      await page.close();
    }
  });
});
