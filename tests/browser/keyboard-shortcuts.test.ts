import { expect, it, onTestFinished } from "vitest";
import { DEFAULT_SERVER_POLICY, DESKTOP_POLICY } from "../../src/server/service-policy.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

async function openReader(servicePolicy = DESKTOP_POLICY) {
  const host = await startHostedReader({ servicePolicy });
  onTestFinished(() => host.close());
  const page = await host.reader("keyboard-reader");
  return { page, database: host.database };
}

it("honors the text size keys shown in Appearance and keeps the new size on reload", async () => {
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
