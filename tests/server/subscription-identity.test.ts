import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { DESKTOP_POLICY } from "../../src/server/service-policy.js";
import { registerReader } from "../helpers/app.js";
import { createTestYouTube } from "../helpers/youtube.js";

const channel = "UCsXVk37bltHxD1rDPwtNM8Q";
const feed = `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`;
const alternate = `https://youtube.com/feeds/videos.xml?channel_id=${channel}`;
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function openReader(limit: number | null = null) {
  const database = new AppDatabase(":memory:", 30, {
    ...DESKTOP_POLICY,
    maxFeedsPerAccount: limit,
  });
  const services = createApplicationServices({ database, credentialCipher: null });
  cleanup.push(
    () => database.close(),
    () => services.refreshService.stop(),
    () => services.extractionQueue.stop(),
    () => services.webFeedService.close(),
  );
  return services;
}

describe("subscription identity", () => {
  it("adopts a channel added without www even when the account is full", () => {
    const { database, refreshService } = openReader(1);
    const { service, connect } = createTestYouTube(database, refreshService, "http://localhost");
    connect(1);
    const original = database.feeds.createFeed(1, {
      feedUrl: alternate,
      title: "My videos",
      paused: true,
      includeShorts: true,
    });
    expect(() => service.reconcile(1, [{ id: channel, title: "Publisher title" }])).not.toThrow();
    expect(service.status(1).feedCount).toBe(1);
    expect(database.feeds.listFeeds(1)).toEqual([original]);
  });

  it("skips aliases during OPML import and keeps distinct channels, searches and RSS paths", () => {
    const { database } = openReader();
    for (const feedUrl of [feed, "https://t.me/NewsDesk", "https://x.com/Example"]) {
      database.feeds.createFeed(1, { feedUrl });
    }
    const result = database.opml.import(
      1,
      `<opml version="2.0"><body>
      <outline xmlUrl="${alternate}"/>
      <outline xmlUrl="https://t.me/s/newsdesk?before=340"/>
      <outline xmlUrl="https://twitter.com/example/with_replies"/>
      <outline xmlUrl="${feed.toLowerCase()}"/>
      <outline xmlUrl="https://x.com/example/search/rss?q=AI"/>
      <outline xmlUrl="https://x.com/example/search/rss?q=ai"/>
      <outline xmlUrl="https://news.test/A"/>
      <outline xmlUrl="https://news.test/a"/>
    </body></opml>`,
    );
    expect(result).toMatchObject({ imported: 5, duplicates: 3, failed: [] });
    expect(database.feeds.listFeeds(1)).toHaveLength(8);
  });

  it("refuses a second subscription or a change to an already followed channel", async () => {
    const services = openReader();
    const { database } = services;
    const app = await createApp({ ...services, authService: new AuthService(database.auth) });
    cleanup.push(() => app.close());
    const headers = { cookie: await registerReader(app) };
    const subscribe = (feedUrl: string) =>
      app.inject({
        method: "POST",
        url: "/api/feeds",
        headers,
        payload: { sourceKind: "published", feedUrl, paused: true },
      });
    expect((await subscribe(alternate)).statusCode).toBe(200);
    const other = (await subscribe("https://news.test/feed")).json();
    expect((await subscribe(feed)).statusCode).toBe(409);
    const edit = await app.inject({
      method: "PATCH",
      url: `/api/feeds/${other.id}`,
      headers,
      payload: { feedUrl: feed },
    });
    expect(edit.statusCode).toBe(409);
    expect(database.feeds.getFeed(1, other.id)).toEqual(other);
  });
});
