import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { FeedRefreshService } from "../../src/server/features/feeds/refresh.js";
import { serve } from "../helpers/publisher.js";
import { localFeedClients } from "../helpers/refresh.js";
import { afterTest } from "../helpers/resources.js";
import { openTestDatabase } from "../helpers/storage.js";

async function setup(maxPending?: number) {
  const requests: string[] = [];
  const waiting: ServerResponse[] = [];
  let received = Promise.withResolvers<void>();
  const origin = await serve((request, response) => {
    requests.push(request.url ?? "");
    waiting.push(response);
    received.resolve();
  });
  const database = openTestDatabase(":memory:");
  const refresh = new FeedRefreshService(
    database,
    localFeedClients(database.quotas, 3_000),
    1,
    maxPending,
  );
  afterTest(async () => {
    const stopping = refresh.stop();
    for (const response of waiting) response.end();
    await stopping;
  });
  return {
    database,
    refresh,
    requests,
    feed: (name: string) => database.feeds.createFeed(1, { feedUrl: `${origin}/${name}.xml` }),
    requested: () => received.promise,
    async reply(path: string) {
      await received.promise;
      expect(waiting).toHaveLength(1);
      received = Promise.withResolvers<void>();
      const response = waiting.shift();
      expect(response?.req.url).toBe(path);
      response
        ?.writeHead(200, { "Content-Type": "application/rss+xml" })
        .end(
          '<rss version="2.0"><channel><title>Arts</title><item><title>Jazz</title><guid>jazz</guid></item></channel></rss>',
        );
    },
  };
}

describe("feed refresh queue", () => {
  it("limits waiting and running refreshes and ignores feeds that are already queued", async () => {
    const { refresh, feed, requests, requested, reply } = await setup(1);
    const first = feed("first");
    const second = feed("second");
    const third = feed("third");

    expect(refresh.request([first.id, second.id, third.id])).toEqual({
      requested: 1,
      refreshingFeedIds: [first.id],
    });
    expect(refresh.request([first.id, second.id, third.id])).toEqual({
      requested: 1,
      refreshingFeedIds: [second.id],
    });
    expect(refresh.request([third.id])).toEqual({ requested: 0, refreshingFeedIds: [] });
    await reply("/first.xml");
    await requested();
    expect(requests).toEqual(["/first.xml", "/second.xml"]);
    expect(refresh.request([first.id])).toEqual({ requested: 1, refreshingFeedIds: [first.id] });

    await reply("/second.xml");
    await reply("/first.xml");
    await refresh.waitForIdle();
    expect(requests).toEqual(["/first.xml", "/second.xml", "/first.xml"]);
  });

  it("finishes running refreshes on shutdown, fails queued ones, and refuses new work", async () => {
    const { database, refresh, feed, requests, requested, reply } = await setup();
    const running = feed("running");
    const queued = feed("queued");
    refresh.request([running.id, queued.id]);
    await requested();
    expect(requests).toEqual(["/running.xml"]);

    const stopping = refresh.stop();
    expect(database.feeds.getFeed(1, queued.id)).toMatchObject({
      refreshing: false,
      lastErrorKind: "network",
      lastError: "The refresh stopped because the server shut down. Refresh the feed again.",
    });
    expect(refresh.request([queued.id])).toEqual({ requested: 0, refreshingFeedIds: [] });

    await reply("/running.xml");
    await stopping;
    expect(database.feeds.getFeed(1, running.id)).toMatchObject({
      refreshing: false,
      lastErrorKind: null,
      totalCount: 1,
    });
    refresh.start();
    expect(requests).toEqual(["/running.xml"]);
  });
});
