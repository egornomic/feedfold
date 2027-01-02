import type { BrowserContext, Locator, Page } from "playwright-core";
import { describe, expect, it, type TestContext } from "vitest";
import type { BootstrapData, Feed, Folder } from "../../src/shared/types.js";
import { openTestReader } from "./hosted-reader.js";

type Input = "mouse" | "touch" | "keyboard";
type Surface = "sidebar" | "folders";
async function setup(surface: Surface, touch: boolean, duplicateNames = false) {
  const host = await openTestReader();
  const context = await host.readerContext("drag-reader", {
    viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    hasTouch: touch,
    isMobile: touch,
  });
  const folder = async (name: string, parentId: number | null = null): Promise<Folder> => {
    const response = await context.request.post("/api/folders", { data: { name, parentId } });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const first = await folder(duplicateNames ? "Work" : "First");
  const second = await folder(duplicateNames ? "Personal" : "Second");
  const nested = await folder(duplicateNames ? "News" : "Nested", second.id);
  const workNews = duplicateNames ? await folder("News", first.id) : null;
  const response = await context.request.post("/api/feeds", {
    data: {
      sourceKind: "published",
      title: "Daily news",
      feedUrl: "https://example.test/feed.xml",
      paused: true,
    },
  });
  expect(response.ok()).toBe(true);
  const feed: Feed = await response.json();
  const page = await context.newPage();
  await page.goto(surface === "sidebar" ? "/articles/unread" : "/feeds");
  if (surface === "folders") {
    await page.getByRole("tab", { name: /^Folders/ }).click();
    await page.getByRole("button", { name: "Expand Top level", exact: true }).click();
  } else if (touch) {
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  }
  const scope = page.locator(surface === "sidebar" ? ".sidebar" : ".folder-management-list");
  const source = scope.locator(
    surface === "sidebar" ? ".feed-nav-item" : ".folder-feed-drag-region",
  );
  await source.scrollIntoViewIfNeeded();
  return {
    context,
    page,
    scope,
    source,
    target: (destination: Folder | null) =>
      destination
        ? surface === "sidebar"
          ? scope.locator(`[data-management-folder-id="${destination.id}"]`)
          : scope.getByRole("group", {
              name: `${destination === nested ? `${second.name} / ` : ""}${destination.name} folder`,
              exact: true,
            })
        : scope.locator(
            surface === "sidebar"
              ? ".sidebar-top-level-drop"
              : ".folder-management-row.is-top-level",
          ),
    feed,
    first,
    second,
    nested,
    workNews,
  };
}

async function location(context: BrowserContext, feed: Feed) {
  const response = await context.request.get("/api/bootstrap");
  const data: BootstrapData = await response.json();
  return data.feeds.find((item) => item.id === feed.id)?.folderId;
}

async function point(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Drag surface is not visible");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function openMove(page: Page, surface: Surface, source: Locator) {
  if (surface === "sidebar") {
    await source.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to folder", exact: true }).click();
  } else {
    await source.click();
  }
}

async function selectMoveFolder(page: Page, name: string) {
  await page.getByRole("combobox", { name: "Folder", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function drag(
  expect: TestContext["expect"],
  page: Page,
  source: Locator,
  target: Locator,
  input: Input,
  outcome: "move" | "cancel" | "invalid" = "move",
) {
  await source.scrollIntoViewIfNeeded();
  const from = await point(source);
  const to = await point(target);
  const cancel = outcome === "cancel";
  const dragging = page.locator(".is-dragging-feed").first();
  const onTarget = () => target.evaluate((element) => !!element.closest(".is-feed-drop-target"));
  if (input === "keyboard") {
    await page.keyboard.press("Space");
    await dragging.waitFor({ state: "attached" });
    const key = to.y > from.y ? "ArrowDown" : "ArrowUp";
    // Use the highlighted destination, independent of the distance a key press moves the row.
    await expect
      .poll(
        async () => {
          await page.keyboard.press(key);
          await page.evaluate(() => new Promise(requestAnimationFrame));
          return onTarget();
        },
        { interval: 20 },
      )
      .toBe(true);
    await page.keyboard.press(cancel ? "Escape" : "Space");
  } else if (input === "touch") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ ...from, id: 1 }],
    });
    await dragging.waitFor({ state: "attached" });
    for (let step = 1; step <= 10; step++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: from.x + ((to.x - from.x) * step) / 10,
            y: from.y + ((to.y - from.y) * step) / 10,
            id: 1,
          },
        ],
      });
    }
    await expect.poll(onTarget).toBe(true);
    await cdp.send("Input.dispatchTouchEvent", {
      type: cancel ? "touchCancel" : "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await dragging.waitFor({ state: "attached" });
    if (outcome !== "invalid") await expect.poll(onTarget).toBe(true);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  }
  await dragging.waitFor({ state: "detached" });
}

it("opens a feed with Space until there is a folder to move it to", async () => {
  const host = await openTestReader();
  const page = await host.reader("drag-reader");
  const feed = host.database.feeds.createFeed(1, {
    title: "Dispatch",
    feedUrl: "https://news.test/dispatch.xml",
  });
  await page.goto("/articles/all");
  const sidebar = page.getByRole("complementary", { name: "Primary navigation" });
  const source = sidebar
    .getByRole("button")
    .filter({ has: page.getByTitle("Dispatch", { exact: true }) });
  await source.press("Space");
  await expect.poll(() => new URL(page.url()).pathname).toBe(`/feeds/${feed.id}/unread`);
  await source.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename feed" }).waitFor();
  expect(await page.getByRole("menuitem", { name: "Move to folder" }).count()).toBe(0);
  await page.keyboard.press("Escape");

  await sidebar.getByRole("button", { name: "Add subscription or folder" }).click();
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await page.getByLabel("Folder name").fill("News");
  await page.getByRole("button", { name: "Create folder" }).click();
  await openMove(page, "sidebar", source);
  await selectMoveFolder(page, "News");
  await page.getByRole("button", { name: "Save folder" }).click();
  await page.getByText("Moved Dispatch to News", { exact: true }).waitFor();
});

it("keeps an untouched move dialog in sync with a move on another device", async ({ expect }) => {
  const { page, context, source, first, second, feed } = await setup("sidebar", false);
  await openMove(page, "sidebar", source);
  const save = page.getByRole("button", { name: "Save folder" });
  const folder = page.getByRole("combobox", { name: "Folder" });
  expect(await folder.innerText()).toBe("Top level");
  const update = await context.request.patch(`/api/feeds/${feed.id}`, {
    data: { folderId: first.id },
  });
  expect(update.ok()).toBe(true);
  await expect.poll(() => folder.innerText()).toBe(first.name);
  expect(await save.isEnabled()).toBe(false);
  await selectMoveFolder(page, second.name);
  await save.click();
  await expect.poll(() => location(context, feed)).toBe(second.id);
});

it.for(["sidebar", "folders"] as const)(
  "keeps keyboard focus on a feed moved to the end of a long list in %s",
  async (surface, { expect }) => {
    const host = await openTestReader();
    const page = await host.reader("drag-reader");
    const archive = host.database.folders.createFolder(1, { name: "Archive" });
    const feed = host.database.feeds.createFeed(1, {
      title: "World news",
      folderId: archive.id,
      feedUrl: "https://news.test/world.xml",
    });
    for (let index = 0; index < 85; index++) {
      host.database.feeds.createFeed(1, {
        title: `Publication ${index}`,
        feedUrl: `https://news.test/${index}.xml`,
      });
    }
    const sidebar = surface === "sidebar";
    await page.goto(sidebar ? "/articles/unread" : "/feeds");
    if (!sidebar) await page.getByRole("tab", { name: /^Folders/ }).click();
    const scope = page.getByRole(sidebar ? "complementary" : "tabpanel");
    await scope.getByRole("button", { name: "Expand Archive" }).click();
    const source = scope
      .getByRole("button")
      .filter({ has: page.getByTitle("World news", { exact: true }) });
    const target = sidebar
      ? scope.locator(".sidebar-top-level-drop")
      : scope.getByRole("group", { name: "Top level folder" });
    await source.focus();
    await drag(expect, page, source, target, "keyboard");
    await expect.poll(() => location(page.context(), feed)).toBeNull();
    await expect.poll(() => source.and(page.locator(":focus")).count()).toBe(1);
    await page.keyboard.press("Enter");
    if (sidebar) await page.waitForURL(`**/feeds/${feed.id}/unread`);
    else await page.getByRole("dialog", { name: "Move to folder" }).waitFor();
  },
);

for (const surface of ["sidebar", "folders"] as const) {
  describe(`${surface} feed moves`, () => {
    it("distinguishes identically named folders when dragging and choosing a destination", async ({
      expect,
    }) => {
      const { context, page, scope, source, target, feed, nested, workNews } = await setup(
        surface,
        false,
        true,
      );
      if (!workNews) throw new Error("Missing second News folder");
      const expectMoved = async (id: number | null, name: string) => {
        await expect.poll(() => location(context, feed)).toBe(id);
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.getByText(`Moved Daily news to ${name}`, { exact: true }).waitFor();
      };
      await scope.getByRole("button", { name: "Expand Personal", exact: true }).click();
      await drag(expect, page, source, target(nested), "mouse");
      await expectMoved(nested.id, "Personal / News");
      await openMove(page, surface, source);
      await selectMoveFolder(page, "Top level");
      await page.getByRole("button", { name: "Save folder", exact: true }).click();
      await expectMoved(null, "Top level");
      await openMove(page, surface, source);
      await selectMoveFolder(page, "Work / News");
      await page.getByRole("button", { name: "Save folder", exact: true }).click();
      await expectMoved(workNews.id, "Work / News");
    });

    it("adds a subscription from the destination folder's menu", async ({ expect }) => {
      const { context, page, scope, target, feed, nested } = await setup(surface, false, true);
      await scope.getByRole("button", { name: "Expand Personal", exact: true }).click();
      if (surface === "sidebar") {
        await target(nested).click({ button: "right" });
      } else {
        await scope.getByRole("button", { name: "Personal / News actions", exact: true }).click();
      }
      await page.getByRole("menuitem", { name: "Add feed to folder", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Move to folder", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await expect.poll(() => location(context, feed)).toBe(nested.id);
      await page.getByText("Moved Daily news to Personal / News", { exact: true }).waitFor();
    });

    it.for(["dialog", "drag"])(
      "allows a retry after the %s destination is deleted in another tab",
      async (method, { expect }) => {
        const { context, page, source, target, feed, first, second } = await setup(surface, false);
        const dialog = page.getByRole("dialog");
        const move = async (folder: Folder) => {
          if (method === "drag") return drag(expect, page, source, target(folder), "mouse");
          await selectMoveFolder(page, folder.name);
          await dialog.getByRole("button", { name: "Save folder", exact: true }).click();
        };
        if (method === "dialog") await openMove(page, surface, source);
        const path = `**/api/feeds/${feed.id}`;
        await page.route(
          path,
          async (route) => {
            const deleted = await context.request.delete(`/api/folders/${first.id}`);
            expect(deleted.ok()).toBe(true);
            await route.continue();
          },
          { times: 1 },
        );
        const rejection = page.waitForResponse(path);
        await move(first);
        expect((await rejection).status()).toBe(400);
        expect(await location(context, feed)).toBeNull();
        if (method === "dialog") {
          await expect
            .poll(() => dialog.getByRole("alert").allTextContents())
            .toEqual([expect.stringContaining("Could not move Daily news")]);
        } else {
          await page.getByText(/Could not move Daily news/).waitFor();
          await expect
            .poll(() => page.getByRole("status").allTextContents())
            .toContain("Move requested for Daily news to First.");
        }
        await move(second);
        await expect.poll(() => location(context, feed)).toBe(second.id);
        await dialog.waitFor({ state: "hidden" });
      },
    );

    for (const input of ["mouse", "touch", "keyboard"] as const) {
      it(`moves a feed with ${input} and lets the reader open it at its destination`, async ({
        expect,
      }) => {
        const { context, page, source, target, feed, first, second, nested } = await setup(
          surface,
          input === "touch",
        );
        if (input === "keyboard") await source.focus();
        const destinations =
          input === "keyboard" ? [first, second, nested, null] : [second, nested];
        for (const destination of destinations) {
          await drag(expect, page, source, target(destination), input);
          await expect.poll(() => location(context, feed)).toBe(destination?.id ?? null);
          await source.waitFor();
          expect(await page.getByRole("dialog", { name: /^(?!Primary navigation$)/ }).count()).toBe(
            0,
          );
          if (input === "keyboard") {
            await expect
              .poll(() => source.evaluate((el) => el === document.activeElement))
              .toBe(true);
          }
        }
        // Keep keyboard focus where the move left it.
        if (input === "keyboard") await page.keyboard.press("Enter");
        else if (input === "touch") await source.tap();
        else await source.click();
        if (surface === "sidebar")
          await expect.poll(() => page.url()).toContain(`/feeds/${feed.id}/`);
        else await page.getByRole("dialog").waitFor();
      });

      it(`cancels a ${input} move without saving a change or opening the feed`, async ({
        expect,
      }) => {
        const { context, page, source, target, feed, first } = await setup(
          surface,
          input === "touch",
        );
        const writes: string[] = [];
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes("/api/feeds/"))
            writes.push(request.url());
        });
        if (input === "keyboard") await source.focus();
        await drag(expect, page, source, target(first), input, "cancel");
        if (input === "mouse") {
          await drag(expect, page, source, target(null), input, "invalid");
          const outside = page.locator(
            surface === "sidebar" ? ".brand" : ".folder-section-heading",
          );
          await drag(expect, page, source, outside, input, "invalid");
        }
        expect(await location(context, feed)).toBeNull();
        expect(writes).toEqual([]);
        expect(page.url()).not.toContain(`/feeds/${feed.id}/`);
        expect(await page.getByRole("dialog", { name: /^(?!Primary navigation$)/ }).count()).toBe(
          0,
        );
      });
    }
  });
}
