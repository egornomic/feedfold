import { expect, it, vi } from "vitest";
import { AuthService } from "../../src/server/features/auth/service.js";
import { createTestApp } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { afterTest } from "../helpers/resources.js";
import { openTestDatabase } from "../helpers/storage.js";

it("keeps X downloads and exported feed addresses on each library's own server", async () => {
  afterTest(() => {
    vi.unstubAllEnvs();
  });

  async function library(name: string) {
    const origin = await serve((_request, response) => {
      response.setHeader("Content-Type", "application/rss+xml");
      response.end(`<rss version="2.0"><channel><title>Press</title><link>https://x.com/press</link>
        <item><link>https://x.com/press/status/2095678312773554533</link>
        <description>From ${name}</description></item></channel></rss>`);
    });
    vi.stubEnv("NITTER_BASE_URLS", origin);
    const database = openTestDatabase(":memory:");
    const { refresh, close } = await createTestApp(database, new AuthService(database.auth), {
      fetchSource: fetch,
    });
    afterTest(close);
    const feed = database.feeds.createFeed(1, { feedUrl: `${origin}/press/rss` });
    return { name, database, refresh, origin, feed };
  }

  const first = await library("Chicago");
  const second = await library("London");
  for (const { name, database, refresh, origin, feed } of [first, second]) {
    expect(database.opml.export(1)).toContain(`xmlUrl="${origin}/press/rss"`);
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(database.articles.listArticlePage(1, { state: "all" }).articles).toMatchObject([
      { summary: `From ${name}` },
    ]);
  }
});
