import { expect, it, onTestFinished } from "vitest";
import { readerArticle, subscribeToFeed } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

it("keeps the active settings page when a slow subscription finishes in the background", async () => {
  const host = await startHostedReader();
  onTestFinished(() => host.close());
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
  const host = await startHostedReader();
  onTestFinished(() => host.close());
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
