import type { Page } from "playwright-core";
import { assert, it } from "vitest";
import type { WebFeedAnalysis } from "../../src/shared/api/web-feeds.js";
import type { Feed } from "../../src/shared/types.js";
import { serve } from "../helpers/publisher.js";
import { testFixture } from "../helpers/resources.js";
import { openTestReader } from "./hosted-reader.js";

function group(label: string, titles: string[]) {
  return `<section id="${label}" aria-label="${label}">${titles
    .map(
      (title) =>
        `<article><h2><a href="/news/${title}">${title}</a></h2><p>An update from ${label}.</p></article>`,
    )
    .join("")}</section>`;
}
const getPublisher = testFixture(async ({ expect }) => {
  const publisher: {
    mode: "old" | "unavailable" | "current";
    downloads: number;
    nextPage?: { requested: PromiseWithResolvers<void>; send: PromiseWithResolvers<void> };
  } = { mode: "current", downloads: 0 };
  const origin = await serve(async (request, response) => {
    if (request.url !== "/updates") return response.writeHead(404).end();
    publisher.downloads++;
    if (publisher.nextPage) {
      const { requested, send } = publisher.nextPage;
      delete publisher.nextPage;
      requested.resolve();
      await send.promise;
    }
    if (publisher.mode === "unavailable") return response.writeHead(503).end();
    response.setHeader("Content-Type", "text/html");
    const groups =
      publisher.mode === "old"
        ? group("Archive", ["Old", "Older", "Oldest"])
        : group("Cards", ["One", "Two", "Three", "Four"]) +
          group("Releases", ["Alpha", "Beta", "Gamma"]);
    return response.end(`<!doctype html><title>Changed page</title><main>${groups}</main>`);
  });
  const pageUrl = `${origin}/updates`;
  const host = await openTestReader({
    fetchSource: fetch,
    webFeed: { allowPrivateNetworks: true, settleQuietMs: 100, settleTimeoutMs: 350 },
  });
  const reader = (username: string) => host.reader(username, { width: 390, height: 844 });
  return { host, pageUrl, publisher, reader, expect };
});

async function subscribe(page: Page, label: string) {
  const { expect, pageUrl } = getPublisher();
  const analysis = await page.request.post("/api/web-feeds/analyze", { data: { url: pageUrl } });
  expect(analysis.ok()).toBe(true);
  const { candidates } = (await analysis.json()) as WebFeedAnalysis;
  const candidate = candidates.find((item) => item.label === label);
  assert.isDefined(candidate);
  const response = await page.request.post("/api/feeds", {
    data: { sourceKind: "web", feedUrl: pageUrl, webConfig: candidate.config },
  });
  expect(response.ok()).toBe(true);
  const feed: Feed = await response.json();
  return { feed, candidate };
}

it("lets a reader follow two different groups on one page and blocks the same group twice", async () => {
  const { expect, host, pageUrl, reader } = getPublisher();
  const page = await reader("groups");
  const { feed, candidate } = await subscribe(page, "Cards");
  expect(feed.webSelectionId).toBe(candidate.id);
  await page.goto(`${host.origin}feeds/add/${encodeURIComponent(pageUrl)}`);
  await page.getByRole("button", { name: "Set up web feed" }).click();
  await page.getByRole("button", { name: /Cards/ }).click();
  expect(await page.getByRole("button", { name: "Already added" }).isDisabled()).toBe(true);
  await page.getByText("Choose a different group").click();
  await page.getByRole("button", { name: /Releases/ }).click();
  await page.getByText("3 selected", { exact: true }).waitFor();
  const add = page.getByRole("button", { name: "Add web feed", exact: true });
  await expect.poll(() => add.isVisible()).toBe(true);
  const created = page.waitForResponse(
    (response) => response.url().endsWith("/api/feeds") && response.request().method() === "POST",
  );
  await add.click();
  expect((await created).status()).toBe(200);
  const { feeds } = await (await page.request.get("/api/bootstrap")).json();
  expect(feeds).toHaveLength(2);
  expect(feeds).toContainEqual(expect.objectContaining({ id: feed.id, totalCount: 4 }));
  expect(feeds).toContainEqual(expect.objectContaining({ feedUrl: pageUrl, totalCount: 3 }));
}, 20000);

async function brokenSubscription() {
  const { expect, publisher, reader } = getPublisher();
  publisher.mode = "old";
  const page = await reader("repairs");
  const { feed } = await subscribe(page, "Archive");
  publisher.mode = "current";
  const path = `/api/feeds/${feed.id}`;
  expect((await page.request.post(`${path}/refresh`)).ok()).toBe(true);
  const details = async (): Promise<Feed> => (await page.request.get(path)).json();
  await expect
    .poll(async () => (await details()).lastErrorKind, { timeout: 5000 })
    .toBe("selection_broken");
  return { page, feed, publisher, details, expect };
}

it("keeps the Repair button appearance when a reader cancels a repair", async () => {
  const { page, expect } = await brokenSubscription();
  await page.goto("/feeds");
  const repair = page.getByRole("button", { name: "Repair", exact: true });
  const appearance = () =>
    repair.evaluate((button) => {
      const { color, fontSize } = getComputedStyle(button);
      return { color, fontSize };
    });
  const before = await appearance();
  await repair.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Choose a different group").waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  expect(await appearance()).toEqual(before);
}, 20000);

it("keeps a manually selected group when retrying a failed web feed repair", async () => {
  const { page, feed, publisher, details, expect } = await brokenSubscription();
  publisher.mode = "unavailable";
  await page.goto("/feeds");
  await page.getByRole("button", { name: "Repair", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save selection", exact: true });
  await dialog.getByText(/HTTP 503/).waitFor();
  expect(await save.isDisabled()).toBe(true);

  publisher.mode = "current";
  await dialog.getByRole("button", { name: "Reload page", exact: true }).click();
  await dialog.getByText(/This page has changed/).waitFor();
  expect(await dialog.getByText(/HTTP 503/).count()).toBe(0);
  await dialog.getByText("Choose a different group").click();
  await dialog.getByRole("button", { name: /Cards Recommended/, pressed: true }).waitFor();
  await dialog.getByRole("button", { name: /Releases/ }).click();
  publisher.mode = "unavailable";
  await save.click();
  await dialog.getByText(/HTTP 503/).waitFor();
  expect((await details()).lastErrorKind).toBe("selection_broken");

  publisher.mode = "current";
  await save.click();
  await page.getByText("Page selection updated for Changed page", { exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden" });
  expect(await details()).toMatchObject({ lastErrorKind: null, lastMatchCount: 3 });
  const result = await page.request.get(`/api/articles?state=all&feedId=${feed.id}`);
  const { articles } = await result.json();
  expect(articles.map((item: { title: string }) => item.title)).toEqual(
    expect.arrayContaining(["Alpha", "Beta", "Gamma"]),
  );
}, 20000);

it("selects the list containing the story when the page also offers a group of sections", async () => {
  const { expect, host, publisher } = getPublisher();
  const page = await host.reader("page-sections");
  await subscribe(page, "Releases");
  const before = publisher.downloads;
  await page.goto("/feeds");
  await page.getByRole("button", { name: "Changed page actions" }).click();
  await page.getByRole("menuitem", { name: "Edit page selection" }).click();
  await page.getByText("3 selected", { exact: true }).waitFor();
  const frame = page.frameLocator('iframe[title^="Select repeating items"]');
  const select = async (title: string) => {
    // Click the visible story, including when a larger selection area overlaps it.
    const entry = frame.getByText(title, { exact: true });
    await entry.scrollIntoViewIfNeeded();
    const box = await entry.boundingBox();
    assert.isNotNull(box);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await select("One");
  await expect.poll(() => page.getByText("4 selected", { exact: true }).isVisible()).toBe(true);
  await select("Alpha");
  await page.getByText("3 selected", { exact: true }).waitFor();
  const review = page.getByRole("region", { name: "Review this entry group" });
  await review.getByText("Beta", { exact: true }).waitFor();
  expect(await review.getByText("Two", { exact: true }).isVisible()).toBe(false);
  await page.keyboard.press("Escape");
  await page.getByText("Choose entries", { exact: true }).waitFor();
  const section = frame.getByRole("button", { name: /represented by Cards$/ });
  await section.press("Space");
  await page.getByText("2 selected", { exact: true }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByText("4 selected", { exact: true }).waitFor();
  expect(publisher.downloads - before).toBe(1);
}, 20000);

it.each(["before saving", "while downloading"])(
  "keeps the selection another tab saved %s",
  async (when) => {
    const { expect, publisher, reader } = getPublisher();
    publisher.mode = "old";
    const first = await reader(when === "before saving" ? "oldtab" : "slowedit");
    const second = await first.context().newPage();
    const gate = { requested: Promise.withResolvers<void>(), send: Promise.withResolvers<void>() };
    try {
      const { feed } = await subscribe(first, "Archive");
      publisher.mode = "current";
      async function edit(page: Page) {
        await page.goto("/feeds");
        await page.getByRole("button", { name: "Changed page actions" }).click();
        await page.getByRole("menuitem", { name: "Edit page selection" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText("Choose a different group").click();
        await dialog.getByRole("button", { name: /Cards Recommended/, pressed: true }).waitFor();
        return dialog.getByRole("button", { name: "Save selection", exact: true });
      }
      const saveCards = await edit(first);
      const saveReleases = await edit(second);
      await second
        .getByRole("dialog")
        .getByRole("button", { name: /Releases/ })
        .click();
      const response = first.waitForResponse(
        (resp) => resp.request().method() === "PATCH" && resp.url().endsWith("/web-feed"),
        { timeout: 12_000 },
      );
      if (when === "while downloading") {
        publisher.nextPage = gate;
        await saveCards.click();
        await gate.requested.promise;
      }
      await saveReleases.click();
      await second.getByText("Page selection updated for Changed page", { exact: true }).waitFor();
      if (when === "before saving") await saveCards.click();
      gate.send.resolve();
      const status = (await response).status();
      const saved = await first.request.get(`/api/feeds/${feed.id}`);
      expect((await saved.json()).lastMatchCount).toBe(3);
      expect(status).toBe(409);
      const dialog = first.getByRole("dialog");
      await dialog.getByText(/selection changed/i).waitFor();
      await dialog.getByRole("button", { name: "Reload page" }).click();
      await dialog.getByText("3 selected", { exact: true }).waitFor();
      await dialog.getByText("Beta", { exact: true }).waitFor();
    } finally {
      gate.send.resolve();
    }
  },
  25_000,
);
