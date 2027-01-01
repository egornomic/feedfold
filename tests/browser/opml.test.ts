import { readFile } from "node:fs/promises";
import type { Download, Page } from "playwright-core";
import { expect, it } from "vitest";
import { openTestReader } from "./hosted-reader.js";

async function follow(page: Page, name: string) {
  const added = await page.request.post("/api/feeds", {
    data: {
      sourceKind: "published",
      title: name,
      feedUrl: `https://${name}.test/feed`,
      paused: true,
    },
  });
  expect(added.ok()).toBe(true);
}

it("exports the current subscriptions and stops an old tab from downloading the next account's list", async ({
  expect,
}) => {
  const host = await openTestReader();
  const first = await host.reader("first-reader");
  await follow(first, "journal");
  await first.goto("/settings/feeds");
  const button = first.getByRole("button", { name: "Export OPML" });
  const download = first.waitForEvent("download");
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("feedfold-subscriptions.opml");
  expect(await readFile(await file.path(), "utf8")).toContain("https://journal.test/feed");

  const next = await first.context().newPage();
  const session = await next.request.post("/api/auth/register", {
    data: { username: "second-reader", password: "reader-password" },
  });
  expect(session.status()).toBe(201);
  await follow(next, "newsletter");

  const downloads: Download[] = [];
  first.on("download", (item) => downloads.push(item));
  await button.click();
  const signIn = first.getByRole("heading", { name: "Sign in", exact: true });
  await expect.poll(async () => downloads.length > 0 || (await signIn.isVisible())).toBe(true);
  for (const item of downloads) {
    expect(await readFile(await item.path(), "utf8")).not.toContain("https://newsletter.test/feed");
  }
  expect(downloads).toHaveLength(0);
  expect(await signIn.isVisible()).toBe(true);
}, 20000);

it("imports subscriptions from Manage feeds after the transfer menu closes", async ({ expect }) => {
  const host = await openTestReader();
  const page = await host.reader("importer");
  await follow(page, "dispatch");
  await page.goto("/feeds");
  const search = page.getByRole("searchbox", { name: "Search feeds or folders" });
  await search.fill("dispatch");
  await page.getByRole("button", { name: "dispatch actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Unsubscribe from feed" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Unsubscribe from feed" }).click();
  await page.getByRole("heading", { name: "No feeds yet" }).waitFor();
  const transfers = page.getByRole("button", { name: "Import or export feeds" });
  await transfers.click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Import OPML" }).click();
  const selection = await chooser;
  await page.getByRole("menuitem", { name: "Import OPML" }).waitFor({ state: "hidden" });
  await selection.setFiles({
    name: "example.opml",
    mimeType: "text/x-opml",
    buffer: Buffer.from(
      '<opml version="2.0"><body><outline type="rss" text="Journal" xmlUrl="https://journal.test/feed"/></body></opml>',
    ),
  });
  await expect
    .poll(async () =>
      (await (await page.request.get("/api/bootstrap")).json()).feeds.map(
        (feed: { title: string }) => feed.title,
      ),
    )
    .toEqual(["Journal"]);
  await page.getByText("OPML imported: 1 imported, 0 duplicates").waitFor();
  expect(await search.inputValue()).toBe("");
  await page.getByRole("button", { name: "Journal actions", exact: true }).waitFor();
}, 20000);

it("identifies each failed subscription and lets the reader retry the same file", async () => {
  const host = await openTestReader();
  const page = await host.reader("importer", { width: 320, height: 568 });
  await follow(page, "journal");
  await page.goto("/feeds");
  const transfers = page.getByRole("button", { name: "Import or export feeds" });
  const report = page.getByRole("dialog", { name: "OPML import" });
  const file = {
    name: "library.opml",
    mimeType: "text/x-opml",
    buffer: Buffer.from(`<opml version="2.0"><body>
      <outline text="Journal" xmlUrl="https://journal.test/feed"/>
      <outline text="Archive" xmlUrl="ftp://archive.test/feed"/>
      <outline text="Sports" xmlUrl="sports.test/rss"/>
      <outline text="Sports" xmlUrl="sports.test/local"/>
      <outline text="Sports" xmlUrl="sports.test/rss"/>
    </body></opml>`),
  };
  for (const fromMenu of [true, false]) {
    if (fromMenu) await transfers.click();
    else await page.goto("/settings/feeds");
    const pending = fromMenu ? host.holdResponse("/api/opml/import") : null;
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole(fromMenu ? "menuitem" : "button", { name: "Import OPML" }).click();
    await (await chooser).setFiles(file);
    if (pending) {
      expect(await pending.ready).toBe(200);
      await page.getByRole("tab", { name: /^Folders/ }).click();
      pending.release();
    }
    await report.getByText("Archive", { exact: true }).waitFor();
    expect(await report.getByRole("listitem").allTextContents()).toEqual([
      expect.stringMatching(/Archive.*ftp:\/\/archive\.test\/feed.*https/),
      expect.stringMatching(/Sports.*sports\.test\/rss.*https/),
      expect.stringMatching(/Sports.*sports\.test\/local.*https/),
      expect.stringMatching(/Sports.*sports\.test\/rss.*https/),
    ]);
    expect(await report.innerText()).toContain("1 duplicate");
    await page.keyboard.press("Escape");
    await report.waitFor({ state: "hidden" });
  }
});
