import { it } from "vitest";
import type { BootstrapData } from "../../src/shared/types.js";
import { replacePrompts } from "../helpers/prompts.js";
import { testFixture } from "../helpers/resources.js";
import { openTestReader } from "./hosted-reader.js";
import { refreshSettings, updateSettings } from "./settings-requests.js";

const getEditor = testFixture(async ({ expect }) => {
  const host = await openTestReader();
  const context = await host.readerContext("prompt-reader");
  return { host, context, expect };
});

it("keeps default prompt drafts during refresh and loads saved values on reopening", async () => {
  const { context, expect } = getEditor();
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto("/settings/ai");
    await page.getByRole("button", { name: "Edit defaults", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit default prompts", exact: true });
    const summary = dialog.locator("#ai-summary-prompt");
    const translation = dialog.locator("#ai-translation-prompt");
    await summary.fill("My unfinished summary instructions");
    await translation.fill("My unfinished translation instructions");

    const saved = await updateSettings(context, {
      summaryPrompt: "Summary instructions saved in another tab",
      translationPrompt: "Translation instructions saved in another tab",
    });
    await refreshSettings(page, (data) => data.settings.summaryPrompt === saved.summaryPrompt);
    expect(await summary.inputValue()).toBe("My unfinished summary instructions");
    expect(await translation.inputValue()).toBe("My unfinished translation instructions");

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Edit defaults", exact: true }).click();
    expect(await summary.inputValue()).toBe(saved.summaryPrompt);
    expect(await translation.inputValue()).toBe(saved.translationPrompt);

    await summary.fill("My saved summary instructions");
    const updated = await updateSettings(context, {
      translationPrompt: "Keep names in the original language",
    });
    await refreshSettings(
      page,
      (data) => data.settings.translationPrompt === updated.translationPrompt,
    );
    expect(await translation.inputValue()).toBe(updated.translationPrompt);
    await dialog.getByRole("button", { name: "Save prompts", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const bootstrap = (await (await context.request.get("/api/bootstrap")).json()) as BootstrapData;
    expect(bootstrap.settings.summaryPrompt).toBe("My saved summary instructions");
    expect(bootstrap.settings.translationPrompt).toBe(updated.translationPrompt);
  } finally {
    await page.close();
  }
});

it("keeps custom prompt drafts and saves them alongside another tab's changes", async () => {
  const { context, expect, host } = getEditor();
  const prompt = { id: crypto.randomUUID(), name: "Original prompt", prompt: "Original task" };
  host.database.settings.updateSettings(1, {
    customPromptChanges: replacePrompts(host.database, 1, [prompt]),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto("/settings/ai");
    await page.getByRole("button", { name: "Edit Original prompt", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit custom prompt", exact: true });
    await dialog.locator("#custom-prompt-name").fill("My draft name");
    await dialog.locator("#custom-prompt-text").fill("My draft task");

    const otherPrompt = { id: crypto.randomUUID(), name: "Another prompt", prompt: "Another task" };
    await updateSettings(context, {
      customPromptChanges: [
        { edit: prompt, name: "Updated elsewhere", prompt: "Changed task" },
        { add: otherPrompt },
      ],
    });
    await refreshSettings(page, (data) => data.settings.customPrompts.length === 2);
    expect(await dialog.locator("#custom-prompt-name").inputValue()).toBe("My draft name");
    expect(await dialog.locator("#custom-prompt-text").inputValue()).toBe("My draft task");
    await dialog.getByRole("button", { name: "Save prompt", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const bootstrap = (await (await context.request.get("/api/bootstrap")).json()) as BootstrapData;
    expect(bootstrap.settings.customPrompts).toEqual([
      { ...prompt, name: "My draft name", prompt: "My draft task" },
      otherPrompt,
    ]);
  } finally {
    await page.close();
  }
});

it.each(["add", "edit", "remove"] as const)(
  "handles a concurrent prompt %s before the reader receives a change notification",
  async (action) => {
    const { context, expect, host } = getEditor();
    const original = { id: crypto.randomUUID(), name: "Dates", prompt: "List dates" };
    const other = { id: crypto.randomUUID(), name: "People", prompt: "List names" };
    host.database.settings.updateSettings(1, {
      customPromptChanges: replacePrompts(host.database, 1, [original]),
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    try {
      await page.goto("/settings/ai");
      await page.getByRole("button", { name: "Edit Dates", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Edit custom prompt" });
      const input = dialog.locator("#custom-prompt-text");
      await input.fill("List past dates");
      const elsewhere = {
        add: { add: other },
        edit: { edit: original, name: original.name, prompt: "List future dates" },
        remove: { remove: original },
      };
      await page.route(
        "**/api/settings",
        async (route) => {
          host.database.settings.updateSettings(1, { customPromptChanges: [elsewhere[action]] });
          await route.continue();
        },
        { times: 1 },
      );
      await dialog.getByRole("button", { name: "Save prompt", exact: true }).click();
      if (action === "add") {
        await dialog.waitFor({ state: "hidden" });
        expect(host.database.settings.getSettings(1).customPrompts).toEqual([
          { ...original, prompt: "List past dates" },
          other,
        ]);
      } else {
        await dialog.getByRole("alert").waitFor();
        expect(await input.inputValue()).toBe("List past dates");
        expect(host.database.settings.getSettings(1).customPrompts).toEqual(
          action === "edit" ? [{ ...original, prompt: "List future dates" }] : [],
        );
        if (action === "remove") {
          await dialog.getByRole("button", { name: "Save as new" }).waitFor();
        }
      }
    } finally {
      await page.close();
    }
  },
);

it("offers to save a draft as a new prompt when another tab deletes the original", async () => {
  const { context, expect, host } = getEditor();
  const prompt = { id: crypto.randomUUID(), name: "Outline", prompt: "List all dates" };
  host.database.settings.updateSettings(1, {
    customPromptChanges: replacePrompts(host.database, 1, [prompt]),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto("/settings/ai");
    await page.getByRole("button", { name: "Edit Outline" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit custom prompt" });
    await dialog.locator("#custom-prompt-text").fill("List countries");
    await updateSettings(context, { customPromptChanges: [{ remove: prompt }] });
    await refreshSettings(page, (data) => data.settings.customPrompts.length === 0);
    await dialog.getByRole("alert").waitFor();
    await dialog.getByRole("button", { name: "Save as new" }).click();
    await dialog.waitFor({ state: "hidden" });
    const saved = host.database.settings.getSettings(1).customPrompts;
    expect(saved).toMatchObject([{ name: "Outline", prompt: "List countries" }]);
    expect(saved[0]?.id).not.toBe(prompt.id);
  } finally {
    await page.close();
  }
});

it("shows a deletion conflict beside the prompts and keeps the newer edit", async () => {
  const { context, expect, host } = getEditor();
  const original = { id: crypto.randomUUID(), name: "Names", prompt: "List names" };
  host.database.settings.updateSettings(1, {
    customPromptChanges: replacePrompts(host.database, 1, [original]),
  });
  const page = await context.newPage();
  try {
    await page.goto("/settings/ai");
    const remove = page.getByRole("button", { name: "Delete Names", exact: true });
    await remove.waitFor();
    host.database.settings.updateSettings(1, {
      customPromptChanges: [{ edit: original, name: "Names", prompt: "List first names" }],
    });
    page.once("dialog", (dialog) => dialog.accept());
    await remove.click();
    await page.getByRole("alert").waitFor();
    const prompts = page.getByRole("region", { name: "Prompts", exact: true });
    expect(await prompts.getByRole("alert").isVisible()).toBe(true);
    await prompts.getByText("List first names", { exact: true }).waitFor();
    expect(host.database.settings.getSettings(1).customPrompts).toEqual([
      { ...original, prompt: "List first names" },
    ]);
  } finally {
    await page.close();
  }
});
