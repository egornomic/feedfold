import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { serve } from "../helpers/publisher.js";

it("downloads each queued article once when two servers resume the same library with one slot", async () => {
  const requests: string[] = [];
  let active = 0;
  let peak = 0;
  const origin = await serve((request, response) => {
    requests.push(request.url ?? "");
    peak = Math.max(peak, ++active);
    setTimeout(() => {
      active--;
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<article><p>${"Reporting from the field. ".repeat(50)}</p></article>`);
    }, 30);
  });
  const dir = await mkdtemp(join(tmpdir(), "feedfold-extractions-"));
  const file = join(dir, "feedfold.db");
  const policy = serverPolicy({ articleExtractionsConcurrent: 1 });
  const open = () =>
    createApplicationServices({
      database: new AppDatabase(file, 30, policy),
      credentialCipher: null,
      feedFetcher: fetch,
    });
  const first = open();
  const second = open();
  const { database } = first;
  onTestFinished(async () => {
    for (const worker of [first, second]) {
      await worker.extractionQueue.stop();
      worker.database.close();
    }
    await rm(dir, { recursive: true, force: true });
  });

  const feedUrl = `${origin}/feed`;
  await database.feeds.previewSubscription(1, feedUrl, async () => ({
    title: "News",
    siteUrl: origin,
    articles: ["spring", "summer", "autumn"].map((name) => ({
      externalId: name,
      title: name,
      url: `${origin}/${name}`,
      author: null,
      publishedAt: null,
      summary: "",
      imageUrl: null,
      feedContentHtml: null,
    })),
  }));
  database.feeds.createFeed(1, { feedUrl });
  const stories = () => database.articles.listArticlePage(1, { state: "all" }).articles;
  for (const article of stories()) {
    database.extractions.requestExtraction(1, article.id);
  }
  first.extractionQueue.start();
  second.extractionQueue.start();
  await Promise.all([first.extractionQueue.waitForIdle(), second.extractionQueue.waitForIdle()]);
  expect(stories().map((article) => article.extractionError)).toEqual([null, null, null]);
  expect(requests.sort()).toEqual(["/autumn", "/spring", "/summer"]);
  expect(peak).toBe(1);
});
