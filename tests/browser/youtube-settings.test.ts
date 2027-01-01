import { beforeAll, it } from "vitest";
import { startRevocationProvider } from "../helpers/youtube-provider.js";
import { getReader } from "./reader-browser-fixture.js";

beforeAll(() => startRevocationProvider());

const withYouTube = { meta: { youtube: true } };

async function openPage(path: string) {
  const { context, origin } = getReader();
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(`${origin}${path}`);
  return page;
}

it("keeps the channel address when a reader cancels account setup", withYouTube, async () => {
  const { expect } = getReader();
  const page = await openPage("feeds/add?type=youtube");
  const address = page.getByRole("textbox", { name: "YouTube channel handle or URL" });
  await address.fill("@kurzgesagt");
  const connect = page.getByRole("button", { name: "Connect YouTube" });
  await connect.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Hide Shorts from your feed?" });
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await connect.and(page.locator(":focus")).waitFor();
  expect(await address.inputValue()).toBe("@kurzgesagt");
});

it("retries a failed disconnect and keeps the imported channel", withYouTube, async () => {
  const { database, expect, server } = getReader();
  const { youtube } = server;
  if (!youtube) throw new Error("Missing YouTube service");
  youtube.connect(1, "rejected-token");
  youtube.service.reconcile(1, [{ id: `UC${"a".repeat(22)}`, title: "Workshop" }]);
  const page = await openPage("settings/feeds?youtube=cancelled");
  const section = page.getByRole("region", { name: "YouTube", exact: true });
  await section
    .getByRole("status")
    .getByText(/connection cancelled/)
    .waitFor();
  expect.soft(await section.innerText()).toMatch(/keep your saved articles/i);
  await section.getByRole("button", { name: "Disconnect", exact: true }).click();
  expect
    .soft(
      await section
        .getByRole("paragraph")
        .filter({ hasText: /Disconnecting/ })
        .innerText(),
    )
    .toMatch(/keep your saved articles/i);
  await section.getByRole("status").waitFor({ state: "hidden" });
  const keep = section.getByRole("button", { name: "Disconnect and keep channels" });
  await keep.click();
  await section
    .getByRole("alert")
    .getByText(/could not disconnect YouTube/)
    .waitFor();
  expect(youtube.service.status(1)).toMatchObject({ connected: true, feedCount: 1 });

  youtube.connect(1);
  await keep.click();
  await section
    .getByRole("status")
    .getByText(/reading history were kept/)
    .waitFor();
  await section.getByRole("alert").waitFor({ state: "hidden" });
  await keep.waitFor({ state: "hidden" });
  expect(youtube.service.status(1)).toMatchObject({ connected: false, feedCount: 0 });
  expect(database.feeds.listFeeds(1).map((feed) => feed.title)).toContain("Workshop");
});

it(
  "lets the reader cancel a rate-limited sign-in and return to settings",
  withYouTube,
  async () => {
    const { expect, readerApi } = getReader();
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await readerApi.post("/api/youtube/connect", {
        data: { filterShorts: true },
      });
      expect(response.status()).toBe(200);
    }
    const page = await openPage("settings/feeds");
    const connect = page.getByRole("button", { name: "Connect YouTube" });
    await connect.click();
    const dialog = page.getByRole("dialog", { name: "Hide Shorts from your feed?" });
    await dialog.getByRole("button", { name: "Hide Shorts", exact: true }).click();
    await dialog
      .getByRole("alert")
      .getByText(/Too many YouTube connection attempts/)
      .waitFor();
    await dialog.getByRole("button", { name: "Cancel YouTube connection" }).click();
    await connect.and(page.locator(":focus")).waitFor();
    expect(await connect.isEnabled()).toBe(true);
  },
);
