import type { BrowserContext, Page } from "playwright-core";
import { expect } from "vitest";
import type { ApiInput } from "../../src/shared/api/operations.js";
import type { AppSettings, BootstrapData } from "../../src/shared/types.js";
export async function refreshSettings(page: Page, check: (data: BootstrapData) => boolean) {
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

export async function updateSettings(context: BrowserContext, change: ApiInput<"updateSettings">) {
  const response = await context.request.patch("/api/settings", { data: change });
  expect(response.status()).toBe(200);
  return (await response.json()) as AppSettings;
}
