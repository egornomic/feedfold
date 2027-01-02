import { expect, it } from "vitest";
import { addJournal } from "../helpers/reader-backlog.js";
import { openTestReader } from "./hosted-reader.js";

async function openRuleEditor() {
  const host = await openTestReader();
  const page = await host.reader("rules");
  const feed = await addJournal(host.database, "https://journal.test");
  await page.goto("/rules");
  await page.getByText("No rules yet", { exact: true }).waitFor();
  const add = page.getByRole("button", { name: "Add rule", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog", { name: /^(Add|Edit) rule$/ });
  const condition = dialog.getByLabel("Text to match for condition 1");
  const save = dialog.getByRole("button", { name: "Save rule", exact: true });
  await condition.fill("spring");
  await dialog.getByText("1 match", { exact: true }).waitFor();
  return { host, feed, page, add, dialog, condition, save };
}

it("updates the preview without losing the draft after another device removes a feed", async ({
  expect,
}) => {
  const { host, feed, dialog, condition } = await openRuleEditor();
  const device = await host.login("rules");
  const removed = await device.request.delete(`/api/feeds/${feed.id}`);
  expect(removed.ok()).toBe(true);
  await expect
    .poll(() => dialog.getByText("No articles in this selection.", { exact: true }).isVisible(), {
      timeout: 3000,
    })
    .toBe(true);
  expect(await dialog.getByRole("link", { name: /spring/ }).count()).toBe(0);
  expect(await condition.inputValue()).toBe("spring");
});

it("requires a new selection when another device removes the feed selected in a draft", async ({
  expect,
}) => {
  const { host, feed, page, dialog, condition, save } = await openRuleEditor();
  const scope = dialog.getByRole("combobox", { name: "Apply to" });
  await scope.click();
  await page.getByRole("option", { name: /News/ }).click();
  await dialog.getByText("1 match", { exact: true }).waitFor();
  const device = await host.login("rules");
  const removed = await device.request.delete(`/api/feeds/${feed.id}`);
  expect(removed.ok()).toBe(true);
  await expect.poll(() => save.isEnabled(), { timeout: 3000 }).toBe(false);
  expect(await scope.innerText()).toContain("Feed removed");
  expect(await condition.inputValue()).toBe("spring");
  await scope.click();
  await page.getByRole("option", { name: "All feeds" }).click();
  await save.click();
  await dialog.waitFor({ state: "detached" });
  expect((await (await device.request.get("/api/rules")).json()).rules).toMatchObject([
    { feedId: null, folderId: null, conditions: [{ pattern: "spring" }] },
  ]);
});

it("withdraws the previous match count until the new condition is checked", async () => {
  const { host, dialog, condition } = await openRuleEditor();
  const impact = dialog.getByText("1 of 3 articles", { exact: true });
  await impact.waitFor();
  const updated = host.holdResponse("/api/rules/preview");
  await condition.fill("winter");
  expect(await updated.ready).toBe(200);
  expect(await impact.isVisible()).toBe(false);
  updated.release();
  await dialog.getByText("No matching articles.", { exact: true }).waitFor();
});

it("keeps the next draft open when the previous rule finishes saving", async () => {
  const { host, page, add, dialog, condition, save } = await openRuleEditor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const pending = host.holdResponse("/api/rules");
  try {
    await save.click();
    expect(await pending.ready).toBe(200);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await add.click();
    await condition.fill("autumn");
  } finally {
    pending.release();
  }
  await page.getByText("Added Filter: spring", { exact: true }).waitFor();
  await page.keyboard.type(" sale");
  expect(await dialog.isVisible()).toBe(true);
  expect(await condition.inputValue()).toBe("autumn sale");
  await save.click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("row").filter({ hasText: "autumn" }).waitFor();
  expect((await (await page.request.get("/api/rules")).json()).rules).toMatchObject([
    { conditions: [{ pattern: "autumn sale" }] },
    { conditions: [{ pattern: "spring" }] },
  ]);
}, 30_000);

it("keeps the save error and the draft together until the reader retries", async () => {
  const { page, dialog, save, condition } = await openRuleEditor();
  await page.context().setOffline(true);
  await save.click();
  await page
    .getByText(/Could not save the rule/)
    .first()
    .waitFor();
  await page.waitForTimeout(3300);
  expect(await dialog.getByRole("alert").allTextContents()).toEqual([
    expect.stringContaining("Check your connection and try again"),
  ]);
  expect(await condition.inputValue()).toBe("spring");
  await page.context().setOffline(false);
  await save.click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("row").filter({ hasText: "spring" }).waitFor();
  expect((await (await page.request.get("/api/rules")).json()).rules).toMatchObject([
    { conditions: [{ pattern: "spring" }] },
  ]);
}, 30_000);

it("renames a rule without reactivating a filter disabled on another device", async () => {
  const { host, page, save, dialog } = await openRuleEditor();
  await save.click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Edit Filter: spring" }).click();
  await dialog.getByRole("textbox", { name: "Rule name" }).fill("Closed season");
  const other = await host.login("rules");
  const {
    rules: [rule],
  } = await (await other.request.get("/api/rules")).json();
  const result = await other.request.patch(`/api/rules/${rule.id}`, {
    data: { enabled: false, conditions: [{ field: "title", pattern: "summer" }] },
  });
  expect(result.status()).toBe(200);
  const articles = async () =>
    (await (await other.request.get("/api/articles?state=all")).json()).articles;
  expect(await articles()).toHaveLength(3);
  await save.click();
  await dialog.waitFor({ state: "detached" });
  expect(await articles()).toHaveLength(3);
  const saved = await (await other.request.get("/api/rules")).json();
  expect(saved.rules).toMatchObject([
    { name: "Closed season", enabled: false, conditions: [{ field: "title", pattern: "summer" }] },
  ]);
}, 30_000);

it("saves with the keyboard immediately after removing a blank condition", async ({ expect }) => {
  const { page, dialog, condition } = await openRuleEditor();
  await dialog.getByRole("button", { name: "Add condition" }).click();
  await dialog.getByRole("button", { name: "Remove condition 2" }).click();
  await condition.press("Control+Enter");
  await expect
    .poll(async () => (await (await page.request.get("/api/rules")).json()).rules, {
      timeout: 2000,
    })
    .toMatchObject([{ conditions: [{ field: "title", pattern: "spring" }] }]);
  await dialog.waitFor({ state: "detached" });
}, 30_000);

it("keeps the rule search focused when a previous deletion finishes", async () => {
  const { host, page, add, save, dialog, condition } = await openRuleEditor();
  await save.click();
  await dialog.waitFor({ state: "detached" });
  await add.click();
  await condition.fill("autumn");
  await save.click();
  await dialog.waitFor({ state: "detached" });

  page.once("dialog", (confirmation) => confirmation.accept());
  const pending = host.holdResponse(/^\/api\/rules\/\d+$/);
  const search = page.getByRole("searchbox", { name: "Search rules" });
  try {
    await page.getByRole("button", { name: "Delete Filter: spring" }).click();
    expect(await pending.ready).toBe(204);
    await search.fill("aut");
  } finally {
    pending.release();
  }
  await page.getByText("Deleted Filter: spring", { exact: true }).waitFor();
  await page.keyboard.type("umn");
  expect(await search.inputValue()).toBe("autumn");
  expect(await page.getByRole("button", { name: "Edit Filter: autumn" }).isVisible()).toBe(true);

  page.once("dialog", (confirmation) => confirmation.accept());
  await page.getByRole("button", { name: "Delete Filter: autumn" }).press("Enter");
  await page.getByText("No rules yet", { exact: true }).waitFor();
  expect(await add.evaluate((button) => button === document.activeElement)).toBe(true);

  await add.click();
  await condition.fill("summer");
  await save.click();
  await dialog.waitFor({ state: "detached" });
  expect(await search.inputValue()).toBe("");
  await page.getByRole("button", { name: "Edit Filter: summer" }).waitFor();
}, 30_000);
