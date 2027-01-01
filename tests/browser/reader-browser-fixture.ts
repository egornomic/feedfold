import type { BrowserContext, Page } from "playwright-core";
import { expect } from "vitest";
import { fetchFrom } from "../helpers/publisher.js";
import { seedReaderBacklog } from "../helpers/reader-backlog.js";
import { testFixture } from "../helpers/resources.js";
import { openTestReader } from "./hosted-reader.js";
import { registerReaderMedia } from "./reader-media.js";

declare module "vitest" {
  interface TaskMeta {
    youtube?: boolean;
  }
}

export const getReader = testFixture(async ({ task, expect }) => {
  const { database, server, origin, holdResponse, readerContext } = await openTestReader({
    auth: { registrationMode: "open", maxAccounts: 4 },
    ...(task.meta.youtube && { youtubeOrigin: "http://127.0.0.1" }),
    routes: registerReaderMedia,
    fetchSource: (url, init) => fetchFrom(apiOrigin)(url, init),
  });
  const apiOrigin = new URL(origin).origin;
  const context = await readerContext("virtual-reader");
  const readerApi = context.request;
  const backlog = seedReaderBacklog(database, "Virtualization backlog", 1200, apiOrigin);
  database.connection.prepare("UPDATE articles SET media_json = ? WHERE id = 2").run(
    JSON.stringify({
      type: "video",
      provider: "youtube",
      embedUrl: `${origin}player`,
      durationSeconds: null,
      viewCount: null,
    }),
  );
  const other = seedReaderBacklog(database, "Other queue", 150);
  database.settings.updateSettings(1, { markReadOnScroll: true, singleKeyShortcuts: true });
  await enableUnreadCounts(context);
  async function open(mode: "magazine" | "grouped") {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(`${origin}feeds/${backlog.feed.id}/all`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", {
        name: mode === "magazine" ? "Magazine view" : "Grouped view",
        exact: true,
      })
      .click();
    await page
      .locator(`.reading-workspace.mode-${mode}[aria-busy="false"] .virtual-article-row`)
      .first()
      .waitFor();
    return page;
  }

  return {
    database,
    server,
    origin,
    context,
    readerApi,
    holdResponse,
    backlog,
    other,
    open,
    expect,
  };
});

export async function enableUnreadCounts(device: BrowserContext) {
  const settings = await device.newPage();
  await settings.goto("/settings");
  const counts = settings.getByRole("switch", { name: "Show unread counts" });
  expect(await counts.getAttribute("aria-checked")).toBe("false");
  await counts.click();
  await settings.close();
}

export const surface = (page: Page) => page.locator("[data-virtuoso-scroller=true]");
export async function bottom(page: Page) {
  await surface(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
}
export async function anchor(page: Page) {
  return surface(page).evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>(".virtual-article-row")].find(
      (item) => item.getBoundingClientRect().bottom > top,
    );
    return { id: row?.dataset.articleId, top: (row?.getBoundingClientRect().top ?? top) - top };
  });
}
export async function settle(page: Page) {
  await page.waitForTimeout(150);
}
