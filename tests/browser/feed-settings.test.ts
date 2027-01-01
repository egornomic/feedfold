import type { Page } from "playwright-core";
import { expect, it, onTestFinished } from "vitest";
import { serve } from "../helpers/publisher.js";
import { addJournal } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

async function feedManager(options?: Parameters<typeof startHostedReader>[0]) {
  const host = await startHostedReader(options);
  onTestFinished(() => host.close());
  const page = await host.reader("posts");
  return { host, page };
}

async function openSettings(page: Page, title: string) {
  await page.getByRole("button", { name: `${title} actions` }).click();
  await page.getByRole("menuitem", { name: "Feed settings" }).click();
  await page.getByRole("dialog").waitFor();
}

it("distinguishes an unreadable feed from an HTTP error in the list and settings", async () => {
  const origin = await serve((request, response) => {
    response.writeHead(request.url === "/down" ? 503 : 200, {
      "Content-Type": "application/rss+xml",
    });
    response.end("The journal has moved to /news.");
  });
  const { host, page } = await feedManager({ fetchSource: fetch });
  const feeds = ["moved", "down"].map((title) =>
    host.database.feeds.createFeed(1, { title, feedUrl: `${origin}/${title}` }),
  );
  const refresh = await page.request.post("/api/refresh", {
    data: { feedIds: feeds.map((feed) => feed.id) },
  });
  expect(refresh.ok()).toBe(true);
  await expect
    .poll(() => feeds.map(({ id }) => host.database.feeds.getFeed(1, id)?.lastErrorKind))
    .toEqual(["parse", "http"]);
  await page.goto("/feeds");
  const list = page.getByRole("list", { name: "Subscriptions" });
  await list.waitFor();
  expect(await list.getByText("HTTP 503", { exact: true }).isVisible()).toBe(true);
  expect.soft(await list.getByText("Unreadable feed", { exact: true }).isVisible()).toBe(true);
  await openSettings(page, "moved");
  const settings = page.getByRole("dialog");
  expect(await settings.getByText("Unreadable feed", { exact: true }).isVisible()).toBe(true);
  expect(await settings.getByText("200", { exact: true }).isVisible()).toBe(true);
});

it("keeps a second device's retweet setting when the first one saves replies", async () => {
  const { host, page } = await feedManager();
  const second = await host.login("posts");
  const created = await page.request.post("/api/feeds", {
    data: {
      sourceKind: "published",
      title: "Updates",
      feedUrl: "https://x.com/updates/rss",
      paused: true,
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const url = `/api/feeds/${id}`;
  await page.goto("/feeds");
  await openSettings(page, "Updates");
  const replies = page.getByRole("switch", { name: "Include replies to other accounts" });
  await expect.poll(() => replies.isEnabled()).toBe(true);
  const delay = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    if (route.request().method() === "PATCH") await delay.promise;
    await route.continue();
  });
  const saving = page.waitForRequest(
    (request) => request.method() === "PATCH" && new URL(request.url()).pathname === url,
  );
  try {
    await replies.click();
    await saving;
    const updated = await second.request.patch(url, {
      data: { xPosts: { includeReplies: false, includeRetweets: true } },
    });
    expect(updated.ok()).toBe(true);
  } finally {
    delay.resolve();
  }
  await page.getByText("Post preferences saved", { exact: true }).waitFor();
  expect((await (await second.request.get(url)).json()).xPosts).toEqual({
    includeReplies: true,
    includeRetweets: true,
  });
  await expect
    .poll(() =>
      page.getByRole("switch", { name: "Include retweets without commentary" }).isChecked(),
    )
    .toBe(true);
}, 20_000);

it("explains and preserves saved articles when unsubscribing from a feed", async () => {
  const { host, page } = await feedManager();
  const feed = await addJournal(host.database, "https://journal.test");
  const {
    articles: [entry],
  } = await (await page.request.get("/api/articles?state=all")).json();
  const saved = await page.request.patch(`/api/articles/${entry.id}/state`, {
    data: { isSaved: true },
  });
  expect(saved.ok()).toBe(true);
  await page.goto("/feeds");
  await page.getByRole("button", { name: `${feed.title} actions` }).click();
  await page.getByRole("menuitem", { name: "Unsubscribe from feed" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  expect.soft(await dialog.innerText()).toMatch(/keep your saved articles/i);
  await dialog.getByRole("button", { name: "Unsubscribe from feed" }).click();
  await dialog.waitFor({ state: "hidden" });
  expect((await (await page.request.get("/api/bootstrap")).json()).feeds).toEqual([]);
  const { articles } = await (await page.request.get("/api/articles?state=saved")).json();
  expect(articles).toMatchObject([{ id: entry.id, title: entry.title }]);
}, 20000);

it("checks for changes from another session each time a reader opens feed settings", async () => {
  const { host, page } = await feedManager();
  const feed = await addJournal(host.database, "https://journal.test");
  await page.goto("/feeds");
  const dialog = page.getByRole("dialog");
  await openSettings(page, feed.title);
  await dialog.getByRole("button", { name: "Pause feed" }).waitFor();
  await expect
    .poll(() => dialog.getByRole("button", { name: "Pause feed" }).isEnabled())
    .toBe(true);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  // Another process writes the library without sending this tab a refresh event.
  host.database.feeds.updateFeed(1, feed.id, { paused: true });

  await openSettings(page, feed.title);
  await expect
    .poll(() => dialog.getByRole("button", { name: "Resume feed" }).isVisible())
    .toBe(true);
}, 20000);
