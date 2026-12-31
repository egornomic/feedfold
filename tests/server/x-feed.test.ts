import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import { discoverFeed } from "../../src/server/feed-discovery.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { QuotaExceededError } from "../../src/server/quota.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { fetchXFeed, nitterBaseUrls, xContentHtml } from "../../src/server/x-feed.js";
import { XMediaService } from "../../src/server/x-media.js";
import { xFeedUrl, xVideoPostIds } from "../../src/shared/x.js";
import { createReaderFeed } from "../helpers/reader-backlog.js";

const cleanups: Array<() => void | Promise<void>> = [];
const POST_ID = "2095678312773554533";
const FEED_URL = "https://x.com/banteg/rss";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function rss(origin: string, ids = [POST_ID]): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>banteg / @banteg</title><link>${origin}/banteg</link>
    ${ids
      .map(
        (id) => `<item><guid isPermaLink="false">${id}</guid>
      <title>A post with a video.</title><link>${origin}/banteg/status/${id}#m</link>
      <description><![CDATA[<p>A post with a video.</p>
        <a href="${origin}/banteg/status/${id}#m"><br>Video<br>
        <img src="${origin}/pic/media%2Fposter.jpg"></a>]]></description>
    </item>`,
      )
      .join("")}
  </channel></rss>`;
}

describe("X video lookup on configured feed servers", () => {
  function fetchThrough(api: string) {
    return (address: string, options?: RequestInit) => {
      const url = new URL(address);
      return fetch(
        url.hostname === "cdn.syndication.twimg.com" ? api + url.pathname + url.search : url,
        options,
      );
    };
  }

  const videoUrl = "https://video.twimg.com/ext_tw_video/123/vid/720x1280/clip.mp4?tag=1";
  const attachment = (url: string) =>
    `<div class="attachments card"><video poster="/pic/media%2Fcover.jpg" data-url="${url}"></video></div>`;
  const post = (id: string, body: string) =>
    `<div id="m"><div class="tweet-body">
      <span class="tweet-date"><a href="/person/status/${id}#m">Today</a></span>
      ${body}</div></div>`;

  it("uses only X when the post already has a playable video", async () => {
    let views = 0;
    const api = await serve((_request, reply) =>
      reply.end(JSON.stringify({ video: { variants: [{ type: "video/mp4", src: videoUrl }] } })),
    );
    const instance = await serve((_request, reply) => {
      views++;
      reply.end();
    });
    vi.stubEnv("NITTER_BASE_URLS", instance);
    const service = new XMediaService(2_000, fetchThrough(api));
    await expect(service.mediaForPost(POST_ID)).resolves.toMatchObject({ url: videoUrl });
    expect(views).toBe(0);
  });

  it("gets the requested video in order after X refuses and reuses it for playback", async () => {
    const requests: string[] = [];
    const api = await serve((_request, reply) => {
      requests.push("X");
      reply.writeHead(403).end();
    });
    const blocked = await serve((request, reply) => {
      requests.push(`blocked${request.url}`);
      reply.end("<title>Verify you are human</title>");
    });
    const working = await serve((request, reply) => {
      requests.push(`working${request.url}`);
      const other = attachment("https://video.twimg.com/other.mp4");
      reply.end(
        post(POST_ID, `<div class="quote">${other}</div>${attachment(videoUrl)}`) +
          `<div class="replies">${other}</div>`,
      );
    });
    vi.stubEnv("NITTER_BASE_URLS", [blocked, working].join(","));
    const service = new XMediaService(2_000, fetchThrough(api));
    const media = await service.mediaForPost(POST_ID);
    expect(media).toEqual({
      url: videoUrl,
      posterUrl: "https://pbs.twimg.com/media/cover.jpg",
      aspectRatio: 720 / 1280,
    });
    expect(await service.mediaForPost(POST_ID)).toEqual(media);
    expect(requests).toEqual(["X", `blocked/i/status/${POST_ID}`, `working/i/status/${POST_ID}`]);
  });

  it("skips a different post, an untrusted file and a quoted video when X omits the MP4", async () => {
    const api = await serve((_request, reply) => reply.end("{}"));
    const other = attachment("https://video.twimg.com/other.mp4");
    const pages = [
      post("111", other),
      post(POST_ID, attachment("https://example.test/clip.mp4")),
      post(POST_ID, `<div class="quote">${other}</div>`) + other,
      post(POST_ID, attachment(videoUrl)),
    ];
    const instances = await Promise.all(
      pages.map((page) => serve((_request, reply) => reply.end(page))),
    );
    vi.stubEnv("NITTER_BASE_URLS", instances.join(","));
    const service = new XMediaService(2_000, fetchThrough(api));
    await expect(service.mediaForPost(POST_ID)).resolves.toMatchObject({ url: videoUrl });
  });

  it("stops when the outbound quota is exhausted", async () => {
    const api = await serve((_request, reply) => reply.writeHead(403).end());
    const instance = await serve((_request, reply) =>
      reply.end(post(POST_ID, attachment(videoUrl))),
    );
    vi.stubEnv("NITTER_BASE_URLS", instance);
    const db = new AppDatabase(":memory:", 10, serverPolicy({ outboundRequestsPerDay: 1 }));
    cleanups.push(() => db.close());
    const service = new XMediaService(2_000, fetchThrough(api), db.quotas);
    await expect(service.mediaForPost(POST_ID)).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("can retry a missing video after a feed server recovers", async () => {
    let available = false;
    const api = await serve((_request, reply) => reply.writeHead(403).end());
    const instance = await serve((_request, reply) => {
      if (!available) {
        reply.writeHead(429).end();
        return;
      }
      reply.end(
        post(
          POST_ID,
          `<div class="attachments"><video poster="https://example.test/cover.jpg">
            <source type="video/mp4" src="${videoUrl}"></video></div>`,
        ),
      );
    });
    vi.stubEnv("NITTER_BASE_URLS", instance);
    const service = new XMediaService(2_000, fetchThrough(api));
    await expect(service.mediaForPost(POST_ID)).rejects.toThrow("playable MP4");
    available = true;
    await expect(service.mediaForPost(POST_ID)).resolves.toMatchObject({
      url: videoUrl,
      posterUrl: null,
    });
  });
});

describe("X RSS instances", () => {
  it("reads a redirected timeline that still links to the original server", async () => {
    let original = "";
    const destination = await serve((_request, response) => response.end(rss(original)));
    original = await serve((_request, response) =>
      response.writeHead(302, { Location: `${destination}/banteg/rss` }).end(),
    );

    const feed = await fetchXFeed(FEED_URL, 2_000, fetch, undefined, [original]);
    expect(feed.siteUrl).toBe("https://x.com/banteg");
    expect(feed.articles[0]).toMatchObject({
      url: `https://x.com/banteg/status/${POST_ID}#m`,
      imageUrl: "https://pbs.twimg.com/media/poster.jpg",
    });
  });

  it("restores video links from the original post without changing prose or unrelated links", async () => {
    const origin = await serve((_request, response) =>
      response.end(`<rss version="2.0"><channel><title>Videos</title>
        <item><guid>post</guid><link>https://x.com/banteg/status/${POST_ID}</link>
          <title>Watch https://youtu.be/vS0TuIPoeBs</title>
          <description><![CDATA[<p>About piped.video/</p>
            <a href="https://mirror.example/watch?v=vS0TuIPoeBs&amp;t=5">mirror.example/watch?v=vS0TuIP…</a>
            <a href="https://mirror.example/vS0TuIPoeBs">Short link</a>
            <a href="https://mirror.example/preferences">Preferences</a>
            <a href="https://mirror.example/watch?v=other-project">Another project</a>
            <a href="https://docs.example/piped.video/help">Manual</a>
            <a href="https://other.example/watch?v=another">Unrelated</a>
            <blockquote><a href="https://mirror.example/shorts/sE-RUu9ClsU">Short clip</a></blockquote>
          ]]></description>
        </item></channel></rss>`),
    );

    const feed = await fetchXFeed(FEED_URL, 2_000, fetch, undefined, [origin]);
    const article = feed.articles[0];
    expect(article?.title).toBe("");
    expect(article?.summary).toContain("About piped.video/");
    const body = JSDOM.fragment(article?.feedContentHtml ?? "");
    expect(body.querySelector("p")?.textContent).toBe("About piped.video/");
    expect([...body.querySelectorAll("a")].map((link) => link.href)).toEqual([
      "https://www.youtube.com/watch?v=vS0TuIPoeBs&t=5",
      "https://youtu.be/vS0TuIPoeBs",
      "https://mirror.example/preferences",
      "https://mirror.example/watch?v=other-project",
      "https://docs.example/piped.video/help",
      "https://other.example/watch?v=another",
      "https://www.youtube.com/shorts/sE-RUu9ClsU",
    ]);
    expect(body.querySelector("a")?.textContent).toContain("youtube.com/watch");
    expect(body.querySelector("blockquote a")?.textContent).toBe("Short clip");
  });

  it("displays canonical X URLs while preserving descriptive labels and unrelated URLs", () => {
    const original = `https://nitter.xitter.cc/Ikebillion_/status/${POST_ID}#m`;
    const canonical = `https://x.com/Ikebillion_/status/${POST_ID}#m`;
    const html = xContentHtml(
      `<a href="${original}">${original}</a>
       <a href="${canonical}">${original}</a>
       <a href="${original}">source post</a>
       <a href="${original}">@Ikebillion_</a>
       <a href="https://example.com">https://example.com</a>
       <a href="${original}">https://example.com/another-page</a>`,
      "https://nitter.xitter.cc",
    );
    const dom = new JSDOM(html ?? "");
    try {
      expect(
        Array.from(dom.window.document.querySelectorAll("a"), (link) => ({
          href: link.href,
          text: link.textContent,
        })),
      ).toEqual([
        { href: canonical, text: canonical },
        { href: canonical, text: canonical },
        { href: canonical, text: "source post" },
        { href: canonical, text: "@Ikebillion_" },
        { href: "https://example.com/", text: "https://example.com" },
        { href: canonical, text: "https://example.com/another-page" },
      ]);
      expect(xContentHtml(html, "https://x.com")).toBe(html);
    } finally {
      dom.window.close();
    }
  });

  it("loads shared-link thumbnails directly from X with their image format and size", async () => {
    let origin = "";
    origin = await serve((_request, response) =>
      response.end(`<?xml version="1.0"?><rss version="2.0"><channel>
        <title>vitalik.eth / @VitalikButerin</title><link>${origin}/VitalikButerin</link>
        <item><guid isPermaLink="false">2096370186094076098</guid>
          <link>${origin}/VitalikButerin/status/2096370186094076098#m</link>
          <description><![CDATA[<p>Progress on Frames (EIP-8141).</p>
            <a href="https://eips.ethereum.org/EIPS/eip-8141">
              <img src="${origin}/pic/card_img%2F2095563548252368896%2F8Ls6L-DN%3Fformat%3Dpng%26name%3D386x202">
              <b>EIP-8141: Frame Transaction</b>
            </a>]]></description>
        </item></channel></rss>`),
    );

    const parsed = await fetchXFeed("https://x.com/VitalikButerin/rss", 500, fetch, undefined, [
      origin,
    ]);
    const imageUrl =
      "https://pbs.twimg.com/card_img/2095563548252368896/8Ls6L-DN?format=png&name=386x202";
    expect(parsed.articles[0]?.imageUrl).toBe(imageUrl);
    const dom = new JSDOM(parsed.articles[0]?.feedContentHtml ?? "");
    try {
      expect(dom.window.document.querySelector("img")?.src).toBe(imageUrl);
      expect(dom.window.document.querySelector("a")?.href).toBe(
        "https://eips.ethereum.org/EIPS/eip-8141",
      );
    } finally {
      dom.window.close();
    }
  });

  it("uses the configured order and accepts new instance hosts without frontend configuration", () => {
    const bases = nitterBaseUrls(
      " https://first.example/ ,https://second.example,https://first.example ",
    );
    expect(bases).toEqual(["https://first.example", "https://second.example"]);
    expect(xFeedUrl("https://second.example/banteg/media?filter=videos", bases)).toBe(
      "https://x.com/banteg/media/rss?filter=videos",
    );
    expect(xFeedUrl("https://unrelated.example/banteg", bases)).toBeNull();
    expect(() => nitterBaseUrls("https://first.example,not-a-url")).toThrow("NITTER_BASE_URLS");
    expect(() => nitterBaseUrls("https://first.example/private/path")).toThrow("NITTER_BASE_URLS");
  });

  it("discovers posts through the third instance after a rate limit and an HTML challenge", async () => {
    const requests: string[] = [];
    const limited = await serve((request, response) => {
      requests.push(`limited:${request.url}`);
      response.writeHead(429).end("Instance has been rate limited.");
    });
    const challenge = await serve((request, response) => {
      requests.push(`challenge:${request.url}`);
      response
        .writeHead(200, { "Content-Type": "text/html" })
        .end("<html><title>Prove You're Human</title></html>");
    });
    let working = "";
    working = await serve((request, response) => {
      requests.push(`working:${request.url}`);
      response.writeHead(200, { "Content-Type": "application/rss+xml" }).end(rss(working));
    });
    vi.stubEnv("NITTER_BASE_URLS", [limited, challenge, working].join(","));

    await expect(
      discoverFeed(`${limited}/banteg/media?filter=videos`, 500, fetch),
    ).resolves.toMatchObject({
      kind: "published",
      preview: {
        feedUrl: "https://x.com/banteg/media/rss?filter=videos",
        siteUrl: "https://x.com/banteg",
        totalArticles: 1,
        articles: [
          {
            title: "",
            url: `https://x.com/banteg/status/${POST_ID}#m`,
            imageUrl: "https://pbs.twimg.com/media/poster.jpg",
          },
        ],
      },
    });
    expect(requests).toEqual([
      "limited:/banteg/media/rss?filter=videos",
      "challenge:/banteg/media/rss?filter=videos",
      "working:/banteg/media/rss?filter=videos",
    ]);
  });

  it("gives the fallback its own deadline when the first instance stops responding", async () => {
    const stalled = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/rss+xml" });
      response.write('<?xml version="1.0"?>');
    });
    let working = "";
    working = await serve((_request, response) => response.end(rss(working)));
    const parsed = await fetchXFeed(FEED_URL, 100, fetch, undefined, [stalled, working]);
    expect(parsed.articles).toHaveLength(1);
    expect(xVideoPostIds(parsed.articles[0]?.url, parsed.articles[0]?.feedContentHtml)).toEqual([
      POST_ID,
    ]);
  });

  it("reports failure without importing an RSS whitelist notice when all instances fail", async () => {
    const notice = await serve((_request, response) =>
      response.end(`
      <rss version="2.0"><channel><title>RSS reader not yet whitelisted!</title>
      <link>https://rss.xcancel.com/banteg/rss</link><item><guid>notice</guid>
      <title>RSS reader not yet whitelisted!</title><link>https://rss.xcancel.com/banteg/rss</link>
      </item></channel></rss>`),
    );
    const disabled = await serve((_request, response) =>
      response.writeHead(403).end("RSS feed is disabled"),
    );
    vi.stubEnv("NITTER_BASE_URLS", [notice, disabled].join(","));
    const database = new AppDatabase(":memory:");
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        500,
        undefined,
        fetch,
      ),
      1,
    );
    cleanups.push(
      () => database.close(),
      () => refresh.stop(),
    );
    const feed = database.feeds.createFeed(1, { feedUrl: FEED_URL });
    refresh.request([feed.id]);
    await refresh.waitForIdle();

    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      lastHttpStatus: 403,
      lastErrorKind: "access_blocked",
      totalCount: 0,
    });
    expect(database.feeds.getFeed(1, feed.id)?.lastError).toContain(
      "RSS contains a notice instead of X posts",
    );
  });

  it("keeps article identities and read/saved state through fallback and instance-list changes", async () => {
    let primaryAvailable = true;
    const requests: string[] = [];
    let primary = "";
    primary = await serve((request, response) => {
      requests.push("primary");
      expect(request.headers["if-none-match"]).toBeUndefined();
      if (!primaryAvailable) response.writeHead(503).end();
      else response.end(rss(primary));
    });
    let fallback = "";
    fallback = await serve((_request, response) => {
      requests.push("fallback");
      response.end(rss(fallback, [POST_ID, "2095678312773554534"]));
    });
    let replacement = "";
    replacement = await serve((_request, response) => {
      requests.push("replacement");
      response.end(rss(replacement, [POST_ID, "2095678312773554534", "2095678312773554535"]));
    });
    vi.stubEnv("NITTER_BASE_URLS", [primary, fallback].join(","));
    const database = new AppDatabase(":memory:");
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        500,
        undefined,
        fetch,
      ),
      1,
    );
    cleanups.push(
      () => database.close(),
      () => refresh.stop(),
    );
    const feed = database.feeds.createFeed(1, { feedUrl: `${primary}/banteg/rss` });
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(requests).toEqual(["primary"]);
    const article = database.articles.listArticlePage(1, { state: "all" }).articles[0];
    if (!article) throw new Error("Expected the initial X post");
    database.articles.updateArticleState(1, article.id, { isRead: true, isSaved: true });

    primaryAvailable = false;
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(requests).toEqual(["primary", "primary", "fallback"]);
    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      feedUrl: FEED_URL,
      totalCount: 2,
      lastErrorKind: null,
    });
    expect(database.articles.getArticle(1, article.id)).toMatchObject({
      isRead: true,
      isSaved: true,
    });

    vi.stubEnv("NITTER_BASE_URLS", replacement);
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(requests.at(-1)).toBe("replacement");
    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      feedUrl: FEED_URL,
      totalCount: 3,
      lastErrorKind: null,
    });
    expect(database.articles.getArticle(1, article.id)).toMatchObject({
      isRead: true,
      isSaved: true,
    });
    const exported = database.opml.export(1);
    expect(exported).toContain(`${replacement}/banteg/rss`);
    expect(database.opml.import(1, exported)).toMatchObject({ imported: 0, duplicates: 1 });
  });

  it("keeps skipped X posts out of Unread when mirrors use their own links as IDs", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => String(BigInt(POST_ID) - BigInt(i)));
    const mirror = async () => {
      const origin: string = await serve((_request, reply) =>
        reply.end(rss(origin, ids).replaceAll(/<guid[^>]*>\d+<\/guid>/g, "")),
      );
      return origin;
    };
    const first = await mirror();
    const second = await mirror();
    const database = new AppDatabase(":memory:");
    cleanups.push(() => database.close());
    const feed = database.feeds.createFeed(1, { feedUrl: FEED_URL });
    const refresh = async (origin: string) => {
      const parsed = await fetchXFeed(FEED_URL, 2_000, fetch, undefined, [origin]);
      database.feeds.completeSourceRefresh(database.feeds.sourceIdForFeed(feed.id), {
        httpStatus: 200,
        etag: null,
        parsed,
      });
    };
    await refresh(first);
    const initial = database.articles.listArticlePage(1, { state: "all" }).articles;
    expect(initial).toHaveLength(10);
    database.articles.markArticlesRead(1, { articleIds: initial.map(({ id }) => id) });
    const newId = String(BigInt(POST_ID) + 1n);
    ids.unshift(newId);
    await refresh(second);
    expect(database.articles.listArticlePage(1, { state: "unread" }).articles).toMatchObject([
      { url: `https://x.com/banteg/status/${newId}#m` },
    ]);
  });
});

describe("X posts in Balanced Unread", () => {
  const link = (id: number, author = "banteg") =>
    `https://x.com/${author}/status/${BigInt(POST_ID) + BigInt(id)}#m`;
  const quote = (id: number, body = "") =>
    `<blockquote>${body}<footer>— <cite><a href="${link(id)}">source</a></cite></footer></blockquote>`;
  function item(id: number, seconds: number | null, prefix = "", body = "", author = "banteg") {
    const date =
      seconds === null ? "" : new Date(Date.UTC(2026, 11, 1, 0, 0, seconds)).toUTCString();
    return `<item><link>${link(id, author)}</link><dc:creator>@${author}</dc:creator>
      <pubDate>${date}</pubDate><title>${prefix}Post ${id}</title>
      <description><![CDATA[<p>Post ${id}</p>${body}]]></description></item>`;
  }

  async function timeline(...items: string[]) {
    let content = "";
    const origin = await serve((_request, response) => response.end(content));
    const db = new AppDatabase(":memory:");
    cleanups.push(() => db.close());
    db.settings.updateSettings(1, { ordering: "balanced" });
    const feed = createReaderFeed(db, "banteg", FEED_URL);
    const refresh = async (...posts: string[]) => {
      content = `<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
        <title>banteg / @banteg</title>${posts.join("")}</channel></rss>`;
      const parsed = await fetchXFeed(FEED_URL, 2_000, fetch, undefined, [origin]);
      db.feeds.completeSourceRefresh(db.feeds.sourceIdForFeed(feed.id), {
        httpStatus: 200,
        etag: null,
        parsed,
      });
    };
    await refresh(...items);
    const unread = () => db.articles.listArticlePage(1, { state: "unread" }).articles;
    return { db, refresh, unread };
  }

  it("places a burst at the newest post but reads it forward, breaking same-second ties by X ID", async () => {
    const { db, unread } = await timeline(
      item(2, 0),
      item(1, 0),
      item(3, 60),
      item(4, 90, "R to @other: "),
      item(5, 95, "RT by @banteg: "),
      item(6, 100, "RT by @banteg: ", "", "other"),
      item(7, 120),
      item(8, 181),
    );
    const rows = unread();
    expect(rows.map((row) => row.summary)).toEqual(
      [8, 1, 2, 3, 7, 6, 5, 4].map((id) => `Post ${id}`),
    );
    const first = rows[1]?.id;
    expect(rows.map((row) => row.storyId)).toEqual([
      undefined,
      first,
      first,
      first,
      first,
      undefined,
      undefined,
      undefined,
    ]);
    expect(db.articles.listArticlePage(1, { state: "unread", groupBy: "feed" }).articles).toEqual(
      rows.slice(0, 5),
    );
    db.settings.updateSettings(1, { sortDirection: "oldest" });
    expect(unread().slice(0, 4)).toEqual(rows.slice(1, 5));
    db.settings.updateSettings(1, { groupRelatedArticles: false, sortDirection: "newest" });
    const individual = db.articles.listArticlePage(1, { state: "all" }).articles;
    expect(unread()).toEqual(individual);
    expect(db.articles.listArticlePage(1, { state: "unread", groupBy: "feed" }).articles).toEqual(
      individual.slice(0, 2),
    );
    db.settings.updateSettings(1, { ordering: "chronological", groupRelatedArticles: true });
    expect(unread()).toEqual(individual);
  });

  it("learns about self-replies on refresh and caps the whole group at 30 minutes", async () => {
    const { refresh, unread } = await timeline(item(1, 0), item(2, 600));
    expect(unread().map((post) => post.storyId)).toEqual([undefined, undefined]);
    const reply = "R to @Banteg: ";
    await refresh(item(1, 0), item(2, 600, reply), item(3, 1800, reply), item(4, 1801, reply));
    const rows = unread();
    const first = rows[1]?.id;
    expect(rows).toMatchObject([
      { url: link(4) },
      { url: link(1), storyId: first },
      { url: link(2), storyId: first, title: "", summary: "Post 2", contentRevision: 1 },
      { url: link(3), storyId: first },
    ]);
    expect(rows[0]?.storyId).toBeUndefined();
  });

  it("follows only direct quotes and keeps an expired quote in the current one-minute burst", async () => {
    const { db, unread } = await timeline(
      item(1, 0),
      item(2, 240),
      item(3, 900, "", quote(1)),
      item(4, 1200, "", `<a href="${link(1)}">link</a>${quote(99, quote(1))}`),
      item(5, 1800, "", quote(3)),
      item(6, 3600),
      item(7, 3605, "", quote(1)),
    );
    const rows = unread();
    expect(rows.map((row) => row.url)).toEqual([6, 7, 1, 3, 5, 4, 2].map((id) => link(id)));
    const latest = rows[0]?.id;
    const first = rows[2]?.id;
    expect(rows.map((row) => row.storyId)).toEqual([
      latest,
      latest,
      first,
      first,
      first,
      undefined,
      undefined,
    ]);
    if (!first) throw new Error("Missing quoted post");
    db.articles.updateArticleState(1, first, { isRead: true });
    expect(unread().map((row) => row.url)).toEqual([6, 7, 3, 5, 4, 2].map((id) => link(id)));
  });

  it("keeps a long thread together and reads it forward in either feed direction", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => i + 1);
    const posts = ids.map((id, i) => item(id, i * 120, i === 0 ? "" : "R to @banteg: "));
    const { db, unread } = await timeline(...posts.reverse());
    for (const sortDirection of ["newest", "oldest"] as const) {
      db.settings.updateSettings(1, { sortDirection });
      const rows = unread();
      expect(rows.map((row) => row.url)).toEqual(ids.map((id) => link(id)));
      expect(new Set(rows.map((row) => row.storyId))).toEqual(new Set([rows[0]?.id]));
    }
  });

  it("does not group undated posts based on import time", async () => {
    const undated = await timeline(item(1, null), item(2, null, "R to @banteg: "));
    expect(undated.unread().map((row) => row.storyId)).toEqual([undefined, undefined]);
  });
});
