import type { BrowserContext, Page } from "playwright-core";
import { expect, it } from "vitest";
import { AuthService } from "../../src/server/features/auth/service.js";
import type { ApiInput } from "../../src/shared/api/operations.js";
import type { AppSettings, BootstrapData } from "../../src/shared/types.js";
import { replacePrompts } from "../helpers/prompts.js";
import { browser, context, database, holdResponse, origin } from "./reader-browser-fixture.js";

async function refreshSettings(page: Page, check: (data: BootstrapData) => boolean) {
  const refreshed = page.waitForEvent("requestfinished", async (request) => {
    if (!request.url().endsWith("/api/bootstrap")) return false;
    const response = await request.response();
    return response?.ok() ? check((await response.json()) as BootstrapData) : false;
  });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await refreshed;
  // Let React apply the response before checking the draft.
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

async function updateSettings(change: ApiInput<"updateSettings">) {
  const response = await context.request.patch("/api/settings", { data: change });
  expect(response.status()).toBe(200);
  return (await response.json()) as AppSettings;
}

it("keeps reading controls usable and saves the last choice while a previous change is pending", async () => {
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/reading`);
    const grouping = page.getByRole("switch", { name: "Group related articles" });
    const direction = page.getByRole("combobox", { name: /^Direction/ });
    await expect.poll(() => grouping.isVisible()).toBe(true);
    const first = holdResponse("/api/settings");
    await grouping.press("Space");
    expect(await first.ready).toBe(200);
    expect(await direction.isEnabled()).toBe(true);
    await expect.poll(() => grouping.isChecked()).toBe(false);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: "Oldest first" }).click();
    await expect.poll(() => direction.innerText()).toBe("Oldest first");
    await grouping.press("Space");
    await expect.poll(() => grouping.isChecked()).toBe(true);
    first.release();
    await expect
      .poll(() => database.settings.getSettings(1))
      .toMatchObject({
        groupRelatedArticles: true,
        sortDirection: "oldest",
      });
    await page.reload();
    expect(await grouping.isChecked()).toBe(true);
    expect(await direction.innerText()).toBe("Oldest first");
  } finally {
    await page.close();
  }
});

it.each(["gemini", "openai"] as const)(
  "refreshes untouched AI fields when another tab saves a %s model",
  async (provider) => {
    const initial = await context.request.patch("/api/ai/features/article_summary", {
      data: { provider: "gemini", model: "initial-model" },
    });
    expect(initial.status()).toBe(200);
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    try {
      await page.goto(`${origin}settings/ai`);
      const model = page.locator("#ai-summary-model");
      const save = page.getByRole("button", { name: "Save model", exact: true });
      expect(await model.inputValue()).toBe("initial-model");
      const updated = await context.request.patch("/api/ai/features/article_summary", {
        data: { provider, model: "updated-model" },
      });
      expect(updated.status()).toBe(200);
      await refreshSettings(
        page,
        (data) => data.aiSettings.features.articleSummary?.model === "updated-model",
      );
      expect(await model.inputValue()).toBe("updated-model");
      expect(await page.locator("#ai-summary-provider").textContent()).toContain(
        provider === "gemini" ? "Google Gemini" : "OpenAI",
      );
      expect(await save.isDisabled()).toBe(true);

      await model.fill("my-saved-model");
      await save.click();
      await page.getByText("AI provider and model saved", { exact: true }).waitFor();
      const refreshed = await context.request.patch("/api/ai/features/article_summary", {
        data: { provider: "gemini", model: "latest-model" },
      });
      expect(refreshed.status()).toBe(200);
      await refreshSettings(
        page,
        (data) => data.aiSettings.features.articleSummary?.model === "latest-model",
      );
      expect(await model.inputValue()).toBe("latest-model");
      expect(await save.isDisabled()).toBe(true);
    } finally {
      await page.close();
    }
  },
);

it("refreshes an untouched translation language, including after a local save", async () => {
  await updateSettings({ translationLanguage: "English" });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/reading`);
    const language = page.getByRole("combobox", { name: "Translation language", exact: true });
    const save = page.getByRole("button", { name: "Save language", exact: true });
    expect(await language.inputValue()).toBe("English");
    await updateSettings({ translationLanguage: "German" });
    await refreshSettings(page, (data) => data.settings.translationLanguage === "German");
    expect(await language.inputValue()).toBe("German");
    expect(await save.isDisabled()).toBe(true);

    await language.fill("Unfinished language");
    await updateSettings({ translationLanguage: "Polish" });
    await refreshSettings(page, (data) => data.settings.translationLanguage === "Polish");
    expect(await language.inputValue()).toBe("Unfinished language");
    await language.fill("German");
    await language.press("Escape");
    expect(await language.inputValue()).toBe("Polish");
    expect(await save.isDisabled()).toBe(true);

    await language.fill("Japanese");
    await language.press("Escape");
    await save.click();
    await page.getByText("Settings saved", { exact: true }).waitFor();
    await updateSettings({ translationLanguage: "French" });
    await refreshSettings(page, (data) => data.settings.translationLanguage === "French");
    expect(await language.inputValue()).toBe("French");
    expect(await save.isDisabled()).toBe(true);
  } finally {
    await page.close();
  }
});

it("keeps a pending API key attached to its selected provider during refresh", async () => {
  const initial = await context.request.patch("/api/ai/features/article_summary", {
    data: { provider: "gemini", model: "key-provider-model" },
  });
  expect(initial.status()).toBe(200);
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/ai`);
    await page.locator("#ai-api-key").fill("unfinished-key");
    const updated = await context.request.patch("/api/ai/features/article_summary", {
      data: { provider: "openai", model: "another-provider-model" },
    });
    expect(updated.status()).toBe(200);
    await refreshSettings(
      page,
      (data) => data.aiSettings.features.articleSummary?.model === "another-provider-model",
    );
    expect(await page.locator("#ai-summary-model").inputValue()).toBe("key-provider-model");
    expect(await page.locator("#ai-summary-provider").textContent()).toContain("Google Gemini");
    expect(await page.locator("#ai-api-key").inputValue()).toBe("unfinished-key");
    await page.locator("#ai-api-key").fill("");
    expect(await page.locator("#ai-summary-model").inputValue()).toBe("another-provider-model");
    expect(await page.locator("#ai-summary-provider").textContent()).toContain("OpenAI");
    expect(await page.getByRole("button", { name: "Save model", exact: true }).isDisabled()).toBe(
      true,
    );
  } finally {
    await page.close();
  }
});

it("keeps default prompt drafts during refresh and loads saved values on reopening", async () => {
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/ai`);
    await page.getByRole("button", { name: "Edit defaults", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit default prompts", exact: true });
    const summary = dialog.locator("#ai-summary-prompt");
    const translation = dialog.locator("#ai-translation-prompt");
    await summary.fill("My unfinished summary instructions");
    await translation.fill("My unfinished translation instructions");

    const saved = await updateSettings({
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
    const updated = await updateSettings({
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

it("keeps the model and key drafts when another tab changes the AI provider", async () => {
  const initial = await context.request.patch("/api/ai/features/article_summary", {
    data: { provider: "gemini", model: "initial-model" },
  });
  expect(initial.status()).toBe(200);
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/ai`);
    const model = page.locator("#ai-summary-model");
    await model.fill("my-unfinished-model");
    const key = page.locator("#ai-api-key");
    await key.fill("unfinished-key");
    const response = await context.request.patch("/api/ai/features/article_summary", {
      data: { provider: "openai", model: "another-tabs-model" },
    });
    expect(response.status()).toBe(200);
    await refreshSettings(
      page,
      (data) => data.aiSettings.features.articleSummary?.model === "another-tabs-model",
    );
    expect(await model.inputValue()).toBe("my-unfinished-model");
    expect(await key.inputValue()).toBe("unfinished-key");
    expect(await page.locator("#ai-summary-model-help").textContent()).toContain("Gemini");

    await page.getByRole("button", { name: "Save model", exact: true }).click();
    await page.getByText("AI provider and model saved", { exact: true }).waitFor();
    const bootstrap = (await (await context.request.get("/api/bootstrap")).json()) as BootstrapData;
    expect(bootstrap.aiSettings.features.articleSummary).toMatchObject({
      provider: "gemini",
      model: "my-unfinished-model",
    });
    await page.getByRole("tab", { name: "Reading", exact: true }).click();
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    expect(await model.inputValue()).toBe("my-unfinished-model");
    expect(await key.inputValue()).toBe("");
  } finally {
    await page.close();
  }
});

it("keeps a translation language draft during refresh and saves it", async () => {
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/reading`);
    const language = page.getByRole("combobox", { name: "Translation language", exact: true });
    await language.fill("Japanese");
    await updateSettings({ translationLanguage: "French" });
    await refreshSettings(page, (data) => data.settings.translationLanguage === "French");
    expect(await language.inputValue()).toBe("Japanese");
    await language.press("Escape");

    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await (await context.request.get("/api/bootstrap")).json()).settings.translationLanguage,
      )
      .toBe("Japanese");
    await expect
      .poll(() => language.evaluate((input) => input.matches(":focus-visible")))
      .toBe(true);
    await page.getByRole("tab", { name: "Reading", exact: true }).press("ArrowRight");
    await page.getByRole("tab", { name: "Feeds", selected: true }).waitFor();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("tab", { name: "AI", selected: true }).waitFor();
    await updateSettings({ translationLanguage: "Polish" });
    await refreshSettings(page, (data) => data.settings.translationLanguage === "Polish");
    await page.getByRole("tab", { name: "Reading", exact: true }).click();
    expect(await language.inputValue()).toBe("Polish");
  } finally {
    await page.close();
  }
});

it("keeps custom prompt drafts and saves them alongside another tab's changes", async () => {
  const prompt = { id: crypto.randomUUID(), name: "Original prompt", prompt: "Original task" };
  database.settings.updateSettings(1, {
    customPromptChanges: replacePrompts(database, 1, [prompt]),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.goto(`${origin}settings/ai`);
    await page.getByRole("button", { name: "Edit Original prompt", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Edit custom prompt", exact: true });
    await dialog.locator("#custom-prompt-name").fill("My draft name");
    await dialog.locator("#custom-prompt-text").fill("My draft task");

    const otherPrompt = { id: crypto.randomUUID(), name: "Another prompt", prompt: "Another task" };
    await updateSettings({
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
    const original = { id: crypto.randomUUID(), name: "Dates", prompt: "List dates" };
    const other = { id: crypto.randomUUID(), name: "People", prompt: "List names" };
    database.settings.updateSettings(1, {
      customPromptChanges: replacePrompts(database, 1, [original]),
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    try {
      await page.goto(`${origin}settings/ai`);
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
          database.settings.updateSettings(1, { customPromptChanges: [elsewhere[action]] });
          await route.continue();
        },
        { times: 1 },
      );
      await dialog.getByRole("button", { name: "Save prompt", exact: true }).click();
      if (action === "add") {
        await dialog.waitFor({ state: "hidden" });
        expect(database.settings.getSettings(1).customPrompts).toEqual([
          { ...original, prompt: "List past dates" },
          other,
        ]);
      } else {
        await dialog.getByRole("alert").waitFor();
        expect(await input.inputValue()).toBe("List past dates");
        expect(database.settings.getSettings(1).customPrompts).toEqual(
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
  const prompt = { id: crypto.randomUUID(), name: "Outline", prompt: "List all dates" };
  database.settings.updateSettings(1, {
    customPromptChanges: replacePrompts(database, 1, [prompt]),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto(`${origin}settings/ai`);
    await page.getByRole("button", { name: "Edit Outline" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit custom prompt" });
    await dialog.locator("#custom-prompt-text").fill("List countries");
    await updateSettings({ customPromptChanges: [{ remove: prompt }] });
    await refreshSettings(page, (data) => data.settings.customPrompts.length === 0);
    await dialog.getByRole("alert").waitFor();
    await dialog.getByRole("button", { name: "Save as new" }).click();
    await dialog.waitFor({ state: "hidden" });
    const saved = database.settings.getSettings(1).customPrompts;
    expect(saved).toMatchObject([{ name: "Outline", prompt: "List countries" }]);
    expect(saved[0]?.id).not.toBe(prompt.id);
  } finally {
    await page.close();
  }
});

it("loads the next account's saved settings without carrying over drafts", async () => {
  const auth = new AuthService(database.auth, 20, { maxAccounts: 2 });
  const other = await auth.register("other-settings-reader", "other-reader-password");
  if (!other) throw new Error("Could not create the second account");
  const account = await browser.newContext({ baseURL: origin });
  try {
    const login = await account.request.post("/api/auth/login", {
      data: { username: "virtual-reader", password: "reader-password" },
    });
    expect(login.status()).toBe(200);
    const page = await account.newPage();
    page.setDefaultTimeout(3000);
    await page.goto("/settings/ai");
    await page.locator("#ai-summary-model").fill("previous-accounts-model-draft");
    await page.locator("#ai-api-key").fill("previous-accounts-key-draft");
    await page.getByRole("button", { name: "Edit defaults", exact: true }).click();
    await page.locator("#ai-summary-prompt").fill("Previous account's prompt draft");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Edit default prompts", exact: true })
      .waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Log out virtual-reader", exact: true }).click();
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const signIn = page.getByRole("region", { name: "Sign in", exact: true });
    await signIn
      .getByRole("textbox", { name: "Username", exact: true })
      .fill("other-settings-reader");
    await signIn.locator("#auth-password").fill("other-reader-password");
    await signIn.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: /^Settings/ }).click();
    await page.getByRole("tab", { name: "AI", exact: true }).click();
    const saved = (await (await account.request.get("/api/bootstrap")).json()) as BootstrapData;
    const provider = saved.aiSettings.providers.find((item) => item.id === "gemini");
    expect(await page.locator("#ai-summary-model").inputValue()).toBe(provider?.defaultModel);
    expect(await page.locator("#ai-api-key").inputValue()).toBe("");
    await page.getByRole("button", { name: "Edit defaults", exact: true }).click();
    expect(await page.locator("#ai-summary-prompt").inputValue()).toBe(
      saved.settings.summaryPrompt,
    );
    expect(await page.locator("#ai-translation-prompt").inputValue()).toBe(
      saved.settings.translationPrompt,
    );
  } finally {
    await account.close();
  }
});

async function openPasswordChange(account: BrowserContext, username: string) {
  const auth = new AuthService(database.auth, 20, { maxAccounts: 100 });
  const reader = await auth.register(username, "step-up-password");
  if (!reader) throw new Error("Could not create the step-up account");
  const login = await account.request.post("/api/auth/login", {
    data: { username, password: "step-up-password" },
  });
  expect(login.status()).toBe(200);
  database.connection
    .prepare("UPDATE sessions SET recent_auth_at = ? WHERE user_id = ?")
    .run(new Date(0).toISOString(), reader.user.id);
  const page = await account.newPage();
  page.setDefaultTimeout(5000);
  await page.goto("/settings/account");
  await page.getByLabel("New password", { exact: true }).fill("a-brand-new-password");
  await page.getByLabel("Confirm new password", { exact: true }).fill("a-brand-new-password");
  const change = page.getByRole("button", { name: "Change password", exact: true });
  const stepUp = page.getByRole("dialog", { name: "Authenticate to continue", exact: true });
  await change.click();
  await stepUp.waitFor();
  return { auth, page, change, stepUp };
}

it("asks for the password again before a sensitive change and retries after a wrong one", async () => {
  const account = await browser.newContext({ baseURL: origin });
  try {
    const { auth, page, change, stepUp } = await openPasswordChange(account, "step-up-reader");
    // The dialog hides the page from accessibility queries, so find the button by its section.
    expect(await page.locator(".account-delete-setting button").isDisabled()).toBe(true);
    await stepUp.getByRole("button", { name: "Cancel", exact: true }).click();
    await stepUp.waitFor({ state: "hidden" });
    await page.getByText("Authentication was cancelled.", { exact: true }).waitFor();

    await change.click();
    await stepUp.getByLabel("Password", { exact: true }).fill("not-the-password");
    await stepUp.getByRole("button", { name: "Continue", exact: true }).click();
    await stepUp.getByRole("alert").waitFor();
    await stepUp.getByLabel("Password", { exact: true }).fill("step-up-password");
    expect(await stepUp.getByRole("alert").count()).toBe(0);
    await stepUp.getByRole("button", { name: "Continue", exact: true }).click();
    await stepUp.waitFor({ state: "hidden" });
    await page
      .getByText("Password changed. Other sessions were signed out", { exact: true })
      .waitFor();
    expect(await auth.login("step-up-reader", "a-brand-new-password")).not.toBeNull();
  } finally {
    await account.close();
  }
});

it("retries only the model after saving a key and losing the connection", async () => {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto(`${origin}settings/ai`);
    const key = page.locator("#ai-api-key");
    const model = page.locator("#ai-summary-model");
    await model.fill("new-reader-model");
    await key.fill(crypto.randomUUID());
    await page.getByRole("button", { name: "Show API key" }).click();
    await page.route("**/api/ai/features/article_summary", (route) => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "Save key", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "API key saved" }).waitFor();
    expect(await key.inputValue()).toBe("");
    expect(await key.getAttribute("type")).toBe("password");
    expect(await model.inputValue()).toBe("new-reader-model");
    await page.getByRole("button", { name: "Save model", exact: true }).click();
    await page.getByText("AI provider and model saved", { exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Replace key", exact: true }).waitFor();
    expect(await model.inputValue()).toBe("new-reader-model");
  } finally {
    await page.close();
  }
});

it("retries a failed password change without repeating successful verification", async () => {
  const account = await browser.newContext({ baseURL: origin });
  try {
    const { auth, page, change, stepUp } = await openPasswordChange(account, "retry-reader");
    await stepUp.getByLabel("Password", { exact: true }).fill("step-up-password");
    await page.route("**/api/auth/password", (route) => route.abort(), { times: 1 });
    await stepUp.getByRole("button", { name: "Continue" }).click();
    await stepUp.waitFor({ state: "hidden" });
    await page.getByRole("alert").waitFor();
    await change.click();
    await page.getByText("Password changed. Other sessions were signed out").waitFor();
    expect(await auth.login("retry-reader", "a-brand-new-password")).not.toBeNull();
  } finally {
    await account.close();
  }
});
