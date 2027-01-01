import { expect, it } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { DEFAULT_SERVER_POLICY, type ServicePolicy } from "../../src/server/service-policy.js";
import type { ImportResult } from "../../src/shared/opml.js";
import type { BootstrapData } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";
import { registerReader } from "../helpers/session.js";
import { limitStorage } from "../helpers/storage.js";

async function openReader(policy?: ServicePolicy) {
  const origin = await serve((_, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end("<rss version='2.0'><channel><title>News</title></channel></rss>");
  });
  const database = new AppDatabase(":memory:", 20, policy);
  const { app, close } = await createTestApp(database, new AuthService(database.auth), {
    fetchSource: fetchFrom(origin),
  });
  afterTest(async () => {
    await close();
    database.close();
  });
  const headers = { cookie: await registerReader(app) };
  const sendBody = (payload: string, contentType = "application/json") =>
    app.inject({
      method: "POST",
      url: "/api/opml/import",
      headers: { ...headers, "content-type": contentType },
      payload,
    });
  return {
    database,
    sendBody,
    upload: (outlines: string) =>
      sendBody(JSON.stringify({ opml: `<opml version="2.0"><body>${outlines}</body></opml>` })),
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

it.each([
  ["a truncated JSON upload", '{"opml":"<opml version=', "application/json", 400],
  ["an empty JSON upload", "", "application/json", 400],
  ["raw XML without the import request", "<opml/>", "application/xml", 415],
] as const)(
  "identifies %s as a request error without disclosing the file",
  async (_, payload, contentType, status) => {
    const { sendBody, library } = await openReader();
    const response = await sendBody(payload, contentType);
    expect(response.statusCode).toBe(status);
    expect(response.json()).toMatchObject({ error: expect.stringMatching(/JSON/) });
    expect(response.body).not.toContain("<opml");
    expect(await library()).toMatchObject({ feeds: [], folders: [] });
  },
);

it("reports an import larger than the HTTP request limit and accepts a smaller file", async () => {
  const { upload, library } = await openReader();
  const tooLarge = await upload(`<!--${"x".repeat(10 * 1024 * 1024)}-->`);
  expect(tooLarge.statusCode).toBe(413);
  expect(tooLarge.json()).toMatchObject({ error: expect.stringMatching(/too large|smaller/i) });
  expect((await upload('<outline text="Journal"/>')).statusCode).toBe(200);
  expect((await library()).folders).toMatchObject([{ name: "Journal" }]);
});
it("reports the server upload limit even if the oversized file is not valid OPML", async () => {
  const { sendBody, library } = await openReader(DEFAULT_SERVER_POLICY);
  const response = await sendBody(JSON.stringify({ opml: "x".repeat(1024 * 1024 + 1) }));
  expect(response.statusCode).toBe(429);
  expect(response.json()).toMatchObject({
    code: "quota_exceeded",
    error: expect.stringContaining("1 MiB"),
  });
  expect(await library()).toMatchObject({ feeds: [], folders: [] });
});
