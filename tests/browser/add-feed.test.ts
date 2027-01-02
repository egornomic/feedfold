import { expect, it } from "vitest";
import { readerArticle, subscribeToFeed } from "../helpers/reader-backlog.js";
import { openTestReader } from "./hosted-reader.js";

it("reopens the selected source from the sidebar and keeps each draft address separate", async () => {
  const host = await openTestReader();
  const page = await host.reader("drafts");
  await page.goto("/articles/all");
  const selectYouTube = async () => {
    await page.getByRole("button", { name: "Add subscription or folder" }).click();
    await page.getByRole("menuitem", { name: "YouTube channel" }).click();
  };
  await selectYouTube();
  const channel = page.getByRole("textbox", { name: "YouTube channel handle or URL" });
  await channel.fill("@workshop");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.getByRole("button", { name: /^X profile/ }).click();
  const profile = page.getByRole("textbox", { name: /X profile/ });
  await profile.fill("@garden");
  await selectYouTube();
  await expect.poll(() => channel.isVisible()).toBe(true);
  expect(await channel.inputValue()).toBe("@workshop");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.getByRole("button", { name: /^X profile/ }).click();
  expect(await profile.inputValue()).toBe("@garden");
  await page.reload();
  await profile.waitFor();
  await page.goBack();
  expect(new URL(page.url()).pathname).toBe("/articles/all");
});

it("leaves a single Manage feeds entry in history after returning from Add feed", async () => {
  const host = await openTestReader();
  const page = await host.reader("returning");
  await subscribeToFeed(host.database, "https://journal.test/feed", {
    title: "Journal",
    siteUrl: null,
    articles: [],
  });
  await page.goto("/articles/saved");
  await page
    .getByRole("button", { name: /^Manage feeds/ })
    .first()
    .click();
  const search = page.getByRole("searchbox", { name: "Search feeds or folders" });
  await search.fill("journal");
  await page.getByRole("button", { name: "Add feed", exact: true }).click();
  await page.getByRole("button", { name: /^Website or feed/ }).click();
  await page.getByRole("button", { name: "All feeds", exact: true }).click();
  await page.getByRole("heading", { name: "Manage feeds" }).waitFor();
  expect(await search.inputValue()).toBe("journal");
  await page.goBack();
  expect(new URL(page.url()).pathname).toBe("/articles/saved");
  await page
    .getByRole("button", { name: /^Manage feeds/ })
    .first()
    .click();
  expect(await search.inputValue()).toBe("");
});

it("offers a usable name for a long channel title without splitting an emoji", async () => {
  const host = await openTestReader();
  await (await host.readerContext("subscriber")).close();
  const url = "https://www.youtube.com/feeds/videos.xml?channel_id=UCworkshop";
  const prefix = `${"Daily stories ".repeat(21)}News`;
  const title = `${prefix}🌱 from our garden`;
  await subscribeToFeed(host.database, url, { title, siteUrl: null, articles: [] });
  const page = await host.reader("gardener");
  await page.goto(`/feeds/add/${encodeURIComponent(url)}`);
  await page.getByRole("heading", { name: title }).waitFor();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  expect(await name.inputValue()).toBe(`${prefix}…`);
  await name.clear();
  await page.getByRole("button", { name: "Add YouTube feed" }).click();
  await page.getByRole("heading", { name: "Manage feeds" }).waitFor();
  const data = await (await page.request.get("/api/bootstrap")).json();
  expect(data.feeds).toMatchObject([{ title: `${prefix}…` }]);
});

it("keeps the active settings page when a slow subscription finishes in the background", async () => {
  const host = await openTestReader();
  // A second account can preview an existing channel directly from the shared library.
  await (await host.readerContext("original-reader")).close();
  const url = "https://www.youtube.com/feeds/videos.xml?channel_id=UCoffice";
  const article = readerArticle({
    title: "January hours",
    url: "https://www.youtube.com/watch?v=hf6ZkXurc9c",
  });
  await subscribeToFeed(host.database, url, {
    title: "Office updates",
    siteUrl: null,
    articles: [{ ...article, externalId: "winter" }],
  });
  const page = await host.reader("background-feed");
  await page.goto("/feeds/add");
  await page.getByRole("button", { name: /^Website or feed/ }).click();
  await page.getByRole("textbox", { name: "Website or feed address" }).fill(url);
  await page.getByRole("button", { name: "Find feed" }).click();
  await page.getByRole("link", { name: "January hours" }).waitFor();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Winter timetable");
  const save = host.holdResponse("/api/feeds");
  await page.getByRole("button", { name: "Add YouTube feed", exact: true }).click();
  expect(await save.ready).toBe(200);
  await page.getByRole("button", { name: /^Settings/ }).click();
  const reading = page.getByRole("tab", { name: "Reading", exact: true });
  await reading.click();
  save.release();
  await page.getByText("Subscribed to Winter timetable", { exact: true }).waitFor();
  expect(await reading.isVisible()).toBe(true);
  expect(new URL(page.url()).pathname).toBe("/settings/reading");
  const data = await (await page.request.get("/api/bootstrap")).json();
  expect(data.feeds).toMatchObject([{ title: "Winter timetable", totalCount: 1 }]);
}, 20000);

it("opens feed management from an empty All articles queue", async () => {
  const host = await openTestReader();
  const page = await host.reader("navigator", { width: 390, height: 844 });
  await subscribeToFeed(host.database, "https://journal.test/empty.xml", {
    title: "Empty subscription",
    siteUrl: null,
    articles: [],
  });
  await page.goto("/articles/all");
  const empty = page.locator(".empty-state");
  await empty.getByRole("heading", { name: "No articles in this view" }).waitFor();
  await empty.getByRole("button", { name: "Manage feeds", exact: true }).click();
  await page.waitForURL("/feeds");
  await page.getByRole("heading", { name: "Manage feeds", exact: true }).waitFor();
  await page
    .getByRole("list", { name: "Subscriptions", exact: true })
    .getByText("Empty subscription", { exact: true })
    .waitFor();
});
