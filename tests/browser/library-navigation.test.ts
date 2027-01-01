import { expect, it, onTestFinished } from "vitest";
import { addJournal } from "../helpers/reader-backlog.js";
import { startHostedReader } from "./hosted-reader.js";

async function openLibrary() {
  const host = await startHostedReader();
  onTestFinished(() => host.close());
  const page = await host.reader("navigator");
  const folder = host.database.folders.createFolder(1, { name: "Journals" });
  const feed = await addJournal(host.database, "https://journal.test", folder.id);
  const {
    articles: [story],
  } = await (await page.request.get("/api/articles?state=all&search=spring")).json();
  return { page, feed, story, folder };
}

it("keeps the open article when the reader unsubscribes from another feed", async () => {
  const { page, story, feed } = await openLibrary();
  const added = await page.request.post("/api/feeds", {
    data: {
      sourceKind: "published",
      feedUrl: "https://briefs.test/rss",
      title: "Daily brief",
      paused: true,
    },
  });
  expect(added.ok()).toBe(true);
  await page.goto(`/articles/${story.id}`);
  const article = page.getByRole("heading", { name: /spring/i });
  await article.waitFor();
  async function unsubscribe(title: string) {
    await page
      .getByRole("complementary", { name: "Primary navigation" })
      .getByTitle(title, { exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unsubscribe from feed" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Unsubscribe from feed" }).click();
    await page.getByText(`Unsubscribed from ${title}`, { exact: true }).waitFor();
  }

  await unsubscribe("Daily brief");
  expect(new URL(page.url()).pathname).toBe(`/articles/${story.id}`);
  expect(await article.isVisible()).toBe(true);

  await unsubscribe(feed.title);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/all");
  await article.waitFor({ state: "hidden" });
});

it("returns to the same search across all subscriptions after deleting the open folder", async () => {
  const { page, folder } = await openLibrary();
  await page.goto(`/folders/${folder.id}/all?q=spring`);
  await page.getByRole("heading", { name: "Journals", exact: true }).waitFor();
  await page.getByRole("button", { name: /^Journals/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete folder" }).click();
  await page.getByText("Deleted folder Journals", { exact: true }).waitFor();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/all");
  expect(new URL(page.url()).searchParams.get("q")).toBe("spring");
  await expect.poll(() => page.getByRole("button", { name: "Open spring" }).count()).toBe(1);
});

it("keeps the saved article in view when another device removes the selected feed", async () => {
  const { page, feed, story } = await openLibrary();
  const saved = await page.request.patch(`/api/articles/${story.id}/state`, {
    data: { isSaved: true },
  });
  expect(saved.ok()).toBe(true);
  await page.goto(`/feeds/${feed.id}/saved?q=spring`);
  const row = page.getByRole("button", { name: "Open spring" });
  await row.waitFor();
  const removed = await page.request.delete(`/api/feeds/${feed.id}`);
  expect(removed.ok()).toBe(true);
  await expect.poll(() => new URL(page.url()).pathname).toBe("/articles/saved");
  expect(new URL(page.url()).searchParams.get("q")).toBe("spring");
  await row.waitFor();
});

it("leaves a selected-text filter behind when Back exits the editor and Rules is opened separately", async () => {
  const { page, feed } = await openLibrary();
  await page.goto(`/feeds/${feed.id}/all`);
  await page.getByRole("button", { name: "Open spring" }).click();
  await page
    .getByText("Journal report for spring.", { exact: true })
    .dblclick({ position: { x: 12, y: 10 } });
  await page.getByRole("button", { name: "Filter articles", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Back to article" }).last().waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Open spring" }).waitFor();
  await page.getByRole("button", { name: /^Rules/ }).click();
  await page
    .getByText("Filter articles or hide parts of them while you read.", { exact: true })
    .waitFor();
  expect(await dialog.isVisible()).toBe(false);
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel" }).waitFor();
  expect(await dialog.getByRole("button", { name: "Back to article" }).count()).toBe(0);
});
