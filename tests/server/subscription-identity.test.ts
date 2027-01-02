import { describe, expect, it } from "vitest";
import { DESKTOP_POLICY } from "../../src/server/service-policy.js";
import type { FeedPreview } from "../../src/shared/feed-preview.js";
import { createTestApp } from "../helpers/app.js";
import { fetchFrom, serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";
import { createTestYouTube } from "../helpers/youtube.js";

const channel = "UCsXVk37bltHxD1rDPwtNM8Q";
const feed = `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`;
const alternate = `https://youtube.com/feeds/videos.xml?channel_id=${channel}`;
const mobile = `https://m.youtube.com/feeds/videos.xml?channel_id=${channel}`;

function openReader(limit: number | null = null) {
  const database = openTestDatabase(":memory:", 30, {
    ...DESKTOP_POLICY,
    maxFeedsPerAccount: limit,
  });
  return database;
}

describe("subscription identity", () => {
  it("reuses the same uploads for a linked mobile feed and a channel ID without Google access", async () => {
    let online = true;
    const publisher = await serve((request, response) => {
      if (!online) return response.writeHead(503).end();
      if (request.url === "/videos") {
        return response
          .writeHead(200, { "Content-Type": "text/html" })
          .end(`<link rel="alternate" type="application/atom+xml" href="${mobile}">`);
      }
      if (request.url !== `/feeds/videos.xml?channel_id=${channel}`) {
        return response.writeHead(404).end();
      }
      return response.writeHead(200, { "Content-Type": "application/atom+xml" }).end(
        `<feed xmlns="http://www.w3.org/2005/Atom"><title>Science</title>
          <entry><title>Lecture</title><link href="https://www.youtube.com/watch?v=abcdefghijk"/></entry>
          <entry><title>Clip</title><link href="https://www.youtube.com/shorts/123456789ab"/></entry>
        </feed>`,
      );
    });
    const database = openReader();
    const { app, close } = await createTestApp(database, createTestAuth(database), {
      fetchSource: fetchFrom(publisher),
    });
    afterTest(close);
    const headers = { cookie: await registerReader(app) };
    const preview = async (url: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/feeds/discover",
        headers,
        payload: { url },
      });
      expect(response.statusCode).toBe(200);
      return response.json<{ preview: FeedPreview }>().preview;
    };
    const linked = await preview(`${publisher}/videos`);
    expect(linked).toMatchObject({
      feedUrl: feed,
      articles: [{ title: "Lecture" }],
      shorts: { articles: [{ title: "Clip" }] },
    });
    online = false;
    const followed = database.feeds.createFeed(1, { feedUrl: linked.feedUrl });
    expect(followed.totalCount).toBe(1);
    expect(await preview(`https://www.youtube.com/channel/${channel}`)).toEqual(linked);
    expect(await preview(alternate)).toEqual(linked);
  });

  it.each([alternate, mobile])("adopts a saved %s even when the account is full", (feedUrl) => {
    const database = openReader(1);
    const { service, connect } = createTestYouTube(database, "http://localhost");
    connect(1);
    const original = database.feeds.createFeed(1, {
      feedUrl: feed,
      title: "My videos",
      paused: true,
      includeShorts: true,
    });
    // Simulate a channel stored before new subscriptions used a single address.
    database.connection.prepare("UPDATE feed_sources SET feed_url = ?").run(feedUrl);
    const saved = database.feeds.getFeed(1, original.id);
    expect(() => service.reconcile(1, [{ id: channel, title: "Publisher title" }])).not.toThrow();
    expect(service.status(1).feedCount).toBe(1);
    expect(database.feeds.listFeeds(1)).toEqual([saved]);
  });

  it("skips aliases during OPML import and keeps distinct channels, searches and RSS paths", () => {
    const database = openReader();
    for (const feedUrl of [feed, "https://t.me/NewsDesk", "https://x.com/Example"]) {
      database.feeds.createFeed(1, { feedUrl });
    }
    const result = database.opml.import(
      1,
      `<opml version="2.0"><body>
      <outline xmlUrl="${alternate}"/>
      <outline xmlUrl="${mobile}"/>
      <outline xmlUrl="https://t.me/s/newsdesk?before=340"/>
      <outline xmlUrl="https://twitter.com/example/with_replies"/>
      <outline xmlUrl="${feed.toLowerCase()}"/>
      <outline xmlUrl="https://x.com/example/search/rss?q=AI"/>
      <outline xmlUrl="https://x.com/example/search/rss?q=ai"/>
      <outline xmlUrl="https://news.test/A"/>
      <outline xmlUrl="https://news.test/a"/>
    </body></opml>`,
    );
    expect(result).toMatchObject({ imported: 5, duplicates: 4, failed: [] });
    expect(database.feeds.listFeeds(1)).toHaveLength(8);
  });

  it("refuses a second subscription or a change to an already followed channel", async () => {
    const database = openReader();
    const { app, close } = await createTestApp(database, createTestAuth(database));
    afterTest(close);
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
