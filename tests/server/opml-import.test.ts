import { expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import type { BootstrapData, ImportResult } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { registerReader } from "../helpers/session.js";
import { limitStorage } from "../helpers/storage.js";

async function openReader() {
  const origin = await serve((_, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end("<rss version='2.0'><channel><title>News</title></channel></rss>");
  });
  const database = new AppDatabase(":memory:");
  const { app, close } = await createTestApp(database, new AuthService(database.auth), {
    fetchSource: fetchFrom(origin),
  });
  onTestFinished(async () => {
    await close();
    database.close();
  });
  const headers = { cookie: await registerReader(app) };
  return {
    database,
    upload: (outlines: string) =>
      app.inject({
        method: "POST",
        url: "/api/opml/import",
        headers,
        payload: { opml: `<opml version="2.0"><body>${outlines}</body></opml>` },
      }),
    library: async () =>
      (await app.inject({ url: "/api/bootstrap", headers })).json<BootstrapData>(),
  };
}

it("rolls back an OPML import when storage fills and accepts the same file after freeing space", async () => {
  const { database, upload, library } = await openReader();
  const entries = Array.from(
    { length: 60 },
    (_, i) => `<outline text="Journal ${i}" xmlUrl="https://example.test/news/${i}"/>`,
  );
  const outlines = `<outline text="News">${entries.join("")}</outline>`;

  const freeSpace = limitStorage(database.connection);
  const failed = await upload(outlines);
  freeSpace();
  expect(failed.statusCode).toBe(507);
  expect(failed.json()).toMatchObject({ code: "quota_exceeded" });
  expect(await library()).toMatchObject({ feeds: [], folders: [] });

  const success = await upload(outlines);
  expect(success.statusCode).toBe(200);
  expect(success.json()).toEqual({ imported: 60, duplicates: 0, failed: [] });
  expect((await library()).feeds).toHaveLength(60);
});

it("uses the folder title and feed URL when OPML omits text labels", async () => {
  const { upload, library } = await openReader();
  const response = await upload(
    '<outline title="News"><outline xmlUrl="https://example.test/feed"/></outline>',
  );
  expect(response.statusCode).toBe(200);
  expect(response.json<ImportResult>().imported).toBe(1);
  const { feeds, folders } = await library();
  expect(folders).toMatchObject([{ name: "News" }]);
  expect(feeds).toMatchObject([{ title: "https://example.test/feed", folderId: folders[0]?.id }]);
});

it("keeps usable subscriptions when OPML contains invalid optional website links", async () => {
  const { upload, library } = await openReader();
  const response =
    await upload(`<outline text="News"><outline text="One" xmlUrl="https://example.test/one" htmlUrl="not a link"/></outline>
    <outline text="News"><outline text="Two" xmlUrl="https://example.test/two" htmlUrl="https://example.test/"/></outline>
    <outline text="Bad source" xmlUrl="ftp://example.test/file"/>`);
  expect(response.json<ImportResult>()).toMatchObject({
    imported: 2,
    failed: [{ title: "Bad source", url: "ftp://example.test/file" }],
  });
  const { feeds, folders } = await library();
  expect(folders).toHaveLength(1);
  expect(feeds).toMatchObject([
    { title: "One", folderId: folders[0]?.id, siteUrl: null },
    { title: "Two", folderId: folders[0]?.id, siteUrl: "https://example.test/" },
  ]);
});
