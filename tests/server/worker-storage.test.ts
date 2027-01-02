import { expect, it } from "vitest";
import { openPublisherReader } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { addJournal, journalEdition } from "../helpers/reader-backlog.js";
import { limitStorage } from "../helpers/storage.js";

it("keeps the library available when the storage limit stops scheduled refreshes", async () => {
  const { database, refreshService } = await openPublisherReader();
  const origin = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(journalEdition());
  });
  const ids = database.connection.transaction(() =>
    Array.from(
      { length: 190 },
      (_, i) => database.feeds.createFeed(1, { feedUrl: `${origin}/news-${i}` }).id,
    ),
  )();
  const freeSpace = limitStorage(database.connection);
  try {
    expect(() => refreshService.start()).not.toThrow();
    expect(database.getBootstrap(1).feeds.filter((feed) => feed.refreshing)).toHaveLength(0);
  } finally {
    freeSpace();
  }
  refreshService.request(ids.slice(0, 1));
  await refreshService.waitForIdle();
  expect(database.articles.listArticlePage(1, { state: "all" }).articles).toHaveLength(1);
});

it("reports the storage limit for a full article and keeps the feed text available", async () => {
  const { database, extractionQueue } = await openPublisherReader();
  const origin = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(`<article><p>${"Reporting from the field. ".repeat(3000)}</p></article>`);
  });
  await addJournal(database, origin);
  const [story] = database.articles.listArticlePage(1, { state: "all" }).articles;
  if (!story) throw new Error("Missing journal entry");
  const download = async () => {
    database.extractions.requestExtraction(1, story.id);
    extractionQueue.start();
    await extractionQueue.waitForIdle();
    return database.articles.getArticle(1, story.id);
  };
  const freeSpace = limitStorage(database.connection);
  try {
    expect(await download()).toMatchObject({
      extractionStatus: "failed",
      extractionError: expect.stringMatching(/storage limit/i),
      feedContentHtml: expect.stringContaining("Journal report"),
    });
  } finally {
    freeSpace();
  }
  expect(await download()).toMatchObject({
    extractionStatus: "complete",
    extractionError: null,
    contentHtml: expect.stringContaining("Reporting from the field"),
  });
});

it("reports a storage limit on delivery and accepts the same edition after space is freed", async () => {
  const { database, refreshService } = await openPublisherReader();
  const edition = journalEdition("News from the field. ".repeat(4000));
  const origin = await serve((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/rss+xml" });
    response.end(edition);
  });
  const feed = await addJournal(database, origin);
  const before = database.articles.listArticlePage(1, { state: "all" }).articles;
  const freeSpace = limitStorage(database.connection);
  try {
    refreshService.request([feed.id]);
    await refreshService.waitForIdle();
    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      lastHttpStatus: 200,
      lastErrorKind: null,
      lastError: null,
      refreshing: false,
      deliveryError: expect.stringMatching(/storage limit/i),
    });
    expect(database.articles.listArticlePage(1, { state: "all" }).articles).toEqual(before);
  } finally {
    freeSpace();
  }
  refreshService.request([feed.id]);
  await refreshService.waitForIdle();
  expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
    deliveryError: null,
    lastError: null,
    totalCount: before.length + 1,
  });
});
