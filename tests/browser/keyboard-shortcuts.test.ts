import { expect, it } from "vitest";
import { DEFAULT_SERVER_POLICY, DESKTOP_POLICY } from "../../src/server/service-policy.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { openTestReader } from "./hosted-reader.js";

async function openReader(servicePolicy = DESKTOP_POLICY) {
  const host = await openTestReader({ servicePolicy });
  const page = await host.reader("keyboard-reader");
  return { page, database: host.database };
}

it("honors the text size keys shown in Appearance and keeps the new size on reload", async ({
  expect,
}) => {
  const { page } = await openReader();
  await page.goto("/settings/appearance");
  const size = page.getByLabel("Article text size", { exact: true });
  expect(await size.textContent()).toBe("18px");
  await page.keyboard.press("]");
  await expect.poll(() => size.textContent()).toBe("19px");
  await page.reload();
  expect(await size.textContent()).toBe("19px");
  await page.keyboard.press("[");
  await expect.poll(() => size.textContent()).toBe("18px");
});

it("shows only available shortcut hints when a reader turns off single keys", async () => {
  const { page, database } = await openReader();
  await addJournal(database, "https://journal.test");
  database.settings.updateSettings(1, { singleKeyShortcuts: false });
  await page.goto("/articles/all");
  await page.getByRole("button", { name: "Open spring" }).click();
  const bar = page.getByRole("toolbar", { name: "Article actions" });
  await bar.waitFor();
  await page.keyboard.press("s");
  expect(
    await bar.getByRole("button", { name: /^Save article/ }).getAttribute("aria-pressed"),
  ).toBe("false");
  await page.keyboard.press("Control+k");
  const jump = page.getByRole("dialog", { name: "Jump to a feed or folder" });
  await jump.waitFor();
  await page.keyboard.press("Escape");
  await jump.waitFor({ state: "hidden" });
  expect(
    await page
      .getByRole("button", {
        name: /^(Save article|Refresh this view|Open keyboard shortcut reference|Settings|Manage feeds) (\(.+\)|g .)$/,
      })
      .count(),
  ).toBe(0);
  await bar.getByRole("button", { name: "Choose an AI action" }).click();
  expect(await page.getByRole("menuitem", { name: /Summarize/ }).innerText()).toBe("Summarize");
});

it("omits refresh commands in Reading settings when the server refreshes feeds automatically", async () => {
  const { page } = await openReader(DEFAULT_SERVER_POLICY);
  await page.goto("/settings/reading");
  await page.getByText("Next article", { exact: true }).waitFor();
  expect(await page.getByText("Refresh the current view", { exact: true }).count()).toBe(0);
  expect(await page.getByText("Refresh all feeds", { exact: true }).count()).toBe(0);
});

it("jumps to a feed from Manage feeds after closing the import menu", async () => {
  const { page, database } = await openReader();
  const feed = await addJournal(database, "https://journal.test");
  await page.goto("/feeds");
  const transfers = page.getByRole("button", { name: "Import or export feeds" });
  const menu = page.getByRole("menuitem", { name: "Import OPML" });
  const jump = page.getByRole("combobox", { name: "Feed or folder name" });
  await transfers.press("Enter");
  await menu.waitFor();
  await page.keyboard.press("Control+k");
  expect(await jump.isVisible()).toBe(false);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+k");
  await expect.poll(() => jump.isVisible()).toBe(true);
  await jump.fill("News");
  await page.getByRole("option", { name: /News/ }).click();
  await page.waitForURL(`**/feeds/${feed.id}/unread`);
  await page.getByRole("button", { name: "Open spring" }).waitFor();
});
