import { expect, it, onTestFinished } from "vitest";
import { addJournal } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

async function openRuleEditor() {
  const host = await startHostedReader();
  onTestFinished(() => host.close());
  const page = await host.reader("rules");
  await addJournal(host.database, "https://journal.test");
  await page.goto("/rules");
  await page.getByText("No rules yet", { exact: true }).waitFor();
  const add = page.getByRole("button", { name: "Add rule", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog");
  const condition = dialog.getByLabel("Text to match for condition 1");
  const save = dialog.getByRole("button", { name: "Save rule", exact: true });
  await condition.fill("spring");
  await dialog.getByText("1 match", { exact: true }).waitFor();
  return { host, page, add, dialog, condition, save };
}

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

it("saves with the keyboard immediately after removing a blank condition", async () => {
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
}, 30_000);
