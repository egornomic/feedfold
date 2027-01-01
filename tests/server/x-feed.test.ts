import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { discoverFeed } from "../../src/server/features/feeds/discovery.js";
import { FeedRefreshService } from "../../src/server/features/feeds/refresh.js";
import { fetchXFeed } from "../../src/server/features/feeds/x/feed.js";
import { XMediaService } from "../../src/server/features/feeds/x/media.js";
import { xContentHtml } from "../../src/server/features/feeds/x/post.js";
import { PublisherClient } from "../../src/server/network/publisher.js";
import { QuotaExceededError } from "../../src/server/quota.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { selectedPreview } from "../../src/shared/feed-preview.js";
import { xVideoPostIds } from "../../src/shared/x.js";
import { completeFeedRefresh, previewFeed } from "../helpers/feeds.js";
import { serve } from "../helpers/publisher.js";
import { createReaderFeed } from "../helpers/reader-backlog.js";
import { localFeedClients } from "../helpers/refresh.js";

const cleanups: Array<() => void | Promise<void>> = [];
const POST_ID = "2095678312773554533";
const FEED_URL = "https://x.com/banteg/rss";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

function openReader() {
  const database = new AppDatabase(":memory:");
  cleanups.push(() => database.close());
  return database;
}

async function openReaders(count: number) {
  const db = openReader();
  const auth = new AuthService(db.auth, 20, { maxAccounts: count });
  for (let id = 1; id <= count; id++) {
    await auth.register(`profile-reader-${id}`, "reader-password");
  }
  return db;
}

async function refreshTimeline(db: AppDatabase, feedId: number, origin: string) {
  const parsed = await fetchXFeed(FEED_URL, 2_000, new PublisherClient(fetch), [origin]);
  completeFeedRefresh(db, feedId, { httpStatus: 200, etag: null, parsed });
}

function readerWithRefresh() {
  const database = openReader();
  const refresh = new FeedRefreshService(database, localFeedClients(database.quotas, 500), 1);
  cleanups.push(() => refresh.stop());
  return { database, refresh };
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
    const service = new XMediaService(new PublisherClient(fetchThrough(api)), 2000);
    await expect(service.mediaForPost(POST_ID)).resolves.toMatchObject({ sourceUrl: videoUrl });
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
    const service = new XMediaService(new PublisherClient(fetchThrough(api)), 2000);
    const media = await service.mediaForPost(POST_ID);
    expect(media).toEqual({
      sourceUrl: videoUrl,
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
    const service = new XMediaService(new PublisherClient(fetchThrough(api)), 2000);
    await expect(service.mediaForPost(POST_ID)).resolves.toMatchObject({ sourceUrl: videoUrl });
  });

  it("stops when the outbound quota is exhausted", async () => {
    const api = await serve((_request, reply) => reply.writeHead(403).end());
    const instance = await serve((_request, reply) =>
      reply.end(post(POST_ID, attachment(videoUrl))),
    );
    vi.stubEnv("NITTER_BASE_URLS", instance);
    const db = new AppDatabase(":memory:", 10, serverPolicy({ outboundRequestsPerDay: 1 }));
    cleanups.push(() => db.close());
    const service = new XMediaService(new PublisherClient(fetchThrough(api), db.quotas), 2000);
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
    const service = new XMediaService(new PublisherClient(fetchThrough(api)), 2000);
    await expect(service.mediaForPost(POST_ID)).rejects.toThrow("playable MP4");
    available = true;
    await expect(service.mediaForPost(POST_ID)).resolves.toMatchObject({
      sourceUrl: videoUrl,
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

    const feed = await fetchXFeed(FEED_URL, 2_000, new PublisherClient(fetch), [original]);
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

    const feed = await fetchXFeed(FEED_URL, 2_000, new PublisherClient(fetch), [origin]);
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
       <a href="/i/broadcasts/2WXdApvVgOEQlK">nitter.xitter.cc/i/broadcasts/2WXdApv…</a>
       <a href="/i/article/2061907337154367865">Read the article</a>
       <a href="https://xcopy.uk/naval/status/1002103360646823936#m">nitter.jaydenha.uk/naval/status/100…</a>
       <a href="http://nitter.mizuki.st/search?f=tweets&amp;q=%23Minecraft">#Minecraft</a>
       <a href="https://shitter.privacy2026.st/t.co/0FclKpOmKl">fortinet.com/resources/cybe…</a>
       <a href="https://docs.example/nitter.net/help">Mirror guide</a>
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
        { href: "https://x.com/i/broadcasts/2WXdApvVgOEQlK", text: "x.com/i/broadcasts/2WXdApv…" },
        { href: "https://x.com/i/article/2061907337154367865", text: "Read the article" },
        {
          href: "https://x.com/naval/status/1002103360646823936#m",
          text: "x.com/naval/status/100…",
        },
        { href: "https://x.com/search?q=%23Minecraft", text: "#Minecraft" },
        { href: "https://t.co/0FclKpOmKl", text: "fortinet.com/resources/cybe…" },
        { href: "https://docs.example/nitter.net/help", text: "Mirror guide" },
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

    const parsed = await fetchXFeed(
      "https://x.com/VitalikButerin/rss",
      500,
      new PublisherClient(fetch),
      [origin],
    );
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

  it("accepts new instance hosts and rejects invalid origins before loading feeds", () => {
    vi.stubEnv("NITTER_BASE_URLS", "https://first.example,https://second.example");
    const db = openReader();
    const subscribe = (feedUrl: string) => db.feeds.createFeed(1, { feedUrl }).feedUrl;
    expect(subscribe("https://second.example/banteg/media?filter=videos")).toBe(
      "https://x.com/banteg/media/rss?filter=videos",
    );
    expect(subscribe("https://unrelated.example/banteg")).toBe("https://unrelated.example/banteg");
    for (const invalid of [
      "https://first.example,not-a-url",
      "https://first.example/private/path",
    ]) {
      vi.stubEnv("NITTER_BASE_URLS", invalid);
      expect(() => createApplicationServices({ database: db, credentialCipher: null })).toThrow(
        "NITTER_BASE_URLS",
      );
    }
  });

  it("exports an RSS feed for other readers and keeps the X profile for names and website links", () => {
    vi.stubEnv("NITTER_BASE_URLS", "https://first.example,https://second.example");
    const db = openReader();
    const copy = openReader();
    const imported = db.opml.import(
      1,
      `<opml version="2.0"><body>
      <outline text="https://nitter.netbub.com/OpenAI/rss"
        xmlUrl="https://nitter.meowing.monster/OpenAI/with_replies/rss"
        htmlUrl="https://nitter.net/OpenAI"/>
      </body></opml>`,
    );
    const profile = "https://x.com/OpenAI";
    expect(imported.imported).toBe(1);
    expect(db.feeds.getFeed(1, imported.feedIds[0] ?? 0)).toMatchObject({
      title: profile,
      siteUrl: profile,
      xPosts: { includeReplies: false, includeRetweets: false },
    });
    const opml = db.opml.export(1);
    const outline = JSDOM.fragment(opml).querySelector("outline");
    expect(outline?.getAttribute("xmlUrl")).toBe("https://first.example/OpenAI/rss");
    for (const field of ["text", "title", "htmlUrl"]) {
      expect(outline?.getAttribute(field)).toBe(profile);
    }
    expect(copy.opml.import(1, opml)).toMatchObject({ imported: 1, duplicates: 0 });
    expect(copy.feeds.listFeeds(1)).toMatchObject([
      { title: profile, siteUrl: profile, feedUrl: `${profile}/rss`, folderId: null },
    ]);
    expect(db.opml.import(1, opml)).toMatchObject({ imported: 0, duplicates: 1 });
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
    // Whitespace, trailing slashes and duplicate hosts must not generate extra attempts.
    vi.stubEnv("NITTER_BASE_URLS", ` ${limited}/ ,${challenge},${limited},${working} `);

    await expect(
      discoverFeed(`${limited}/banteg/media?filter=videos`, 500, new PublisherClient(fetch)),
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
    const parsed = await fetchXFeed(FEED_URL, 100, new PublisherClient(fetch), [stalled, working]);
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
    const { database, refresh } = readerWithRefresh();
    const feed = database.feeds.createFeed(1, { feedUrl: FEED_URL });
    refresh.request([feed.id]);
    await refresh.waitForIdle();

    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      lastHttpStatus: 403,
      lastErrorKind: "access_blocked",
      totalCount: 0,
    });
    const error = database.feeds.getFeed(1, feed.id)?.lastError;
    expect(error).toContain("RSS contains a notice instead of X posts");
    expect(error).toContain("HTTP 403");
    expect(error).not.toContain(new URL(notice).host);
    expect(error).not.toContain(new URL(disabled).host);
  });

  it("keeps article identities and read/saved state through fallback and instance-list changes", async () => {
    let primaryAvailable = true;
    const requests: string[] = [];
    let primary = "";
    primary = await serve((request, response) => {
      requests.push(`primary:${request.url}`);
      expect(request.headers["if-none-match"]).toBeUndefined();
      if (!primaryAvailable) response.writeHead(503).end();
      else response.end(rss(primary));
    });
    let fallback = "";
    fallback = await serve((request, response) => {
      requests.push(`fallback:${request.url}`);
      response.writeHead(203).end(rss(fallback, [POST_ID, "2095678312773554534"]));
    });
    let replacement = "";
    replacement = await serve((request, response) => {
      requests.push(`replacement:${request.url}`);
      response.end(rss(replacement, [POST_ID, "2095678312773554534", "2095678312773554535"]));
    });
    vi.stubEnv("NITTER_BASE_URLS", [primary, fallback].join(","));
    const { database, refresh } = readerWithRefresh();
    const feed = database.feeds.createFeed(1, { feedUrl: `${primary}/banteg/rss` });
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(requests.splice(0)).toEqual(["primary:/banteg/with_replies/rss", "primary:/banteg/rss"]);
    const article = database.articles.listArticlePage(1, { state: "all" }).articles[0];
    if (!article) throw new Error("Expected the initial X post");
    database.articles.updateArticleState(1, article.id, { isRead: true, isSaved: true });

    primaryAvailable = false;
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(requests.splice(0)).toEqual([
      "primary:/banteg/with_replies/rss",
      "fallback:/banteg/with_replies/rss",
      "primary:/banteg/rss",
      "fallback:/banteg/rss",
    ]);
    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      feedUrl: FEED_URL,
      totalCount: 2,
      lastHttpStatus: 203,
      lastErrorKind: null,
    });
    expect(database.articles.getArticle(1, article.id)).toMatchObject({
      isRead: true,
      isSaved: true,
    });

    vi.stubEnv("NITTER_BASE_URLS", replacement);
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(requests).toEqual(["replacement:/banteg/with_replies/rss", "replacement:/banteg/rss"]);
    expect(database.feeds.getFeed(1, feed.id)).toMatchObject({
      feedUrl: FEED_URL,
      totalCount: 3,
      lastHttpStatus: 200,
      lastErrorKind: null,
    });
    expect(database.articles.getArticle(1, article.id)).toMatchObject({
      isRead: true,
      isSaved: true,
    });
    const exported = database.opml.export(1);
    expect(exported).toContain(`xmlUrl="${replacement}/banteg/rss"`);
    expect(exported).toContain('htmlUrl="https://x.com/banteg"');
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
    const database = openReader();
    const feed = database.feeds.createFeed(1, { feedUrl: FEED_URL });
    await refreshTimeline(database, feed.id, first);
    const initial = database.articles.listArticlePage(1, { state: "all" }).articles;
    expect(initial).toHaveLength(10);
    database.articles.markArticlesRead(1, { articleIds: initial.map(({ id }) => id) });
    const newId = String(BigInt(POST_ID) + 1n);
    ids.unshift(newId);
    await refreshTimeline(database, feed.id, second);
    expect(database.articles.listArticlePage(1, { state: "unread" }).articles).toMatchObject([
      { url: `https://x.com/banteg/status/${newId}#m` },
    ]);
  });
});

describe("X subscriptions and Balanced Unread", () => {
  const postId = (offset: number) => String(BigInt(POST_ID) + BigInt(offset));
  const link = (id: number, author = "banteg") => `https://x.com/${author}/status/${postId(id)}#m`;
  const status = (id: string, extra = "") => `<div class="timeline-item"><div class="tweet-body">
      <div class="tweet-header"><span class="tweet-date"><a href="/banteg/status/${id}#m">Date</a></span></div>
      <div class="tweet-content">Post ${id}</div>${extra}</div></div>`;
  const quote = (id: number, body = "") =>
    `<blockquote>${body}<footer>— <cite><a href="${link(id)}">source</a></cite></footer></blockquote>`;
  function item(id: number, seconds: number | null, prefix = "", body = "", author = "banteg") {
    const date =
      seconds === null ? "" : new Date(Date.UTC(2026, 11, 1, 0, 0, seconds)).toUTCString();
    return `<item><link>${link(id, author)}</link><dc:creator>@${author}</dc:creator>
      <pubDate>${date}</pubDate><title>${prefix}Post ${id}</title>
      <description><![CDATA[<p>Post ${id}</p>${body}]]></description></item>`;
  }

  const channel = (...items: string[]) =>
    `<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
      <title>banteg / @banteg</title>${items.join("")}</channel></rss>`;
  const bareQuote = (id: number, time: number, separator = "<hr/>") =>
    item(id, time, "", quote(90))
      .replace(`<title>Post ${id}</title>`, "<title></title>")
      .replace(`<p>Post ${id}</p>`, separator);

  it("keeps the first reader's preview when another reader checks the profile again", async () => {
    let latest = item(1, 0);
    const origin = await serve((request, response) => {
      if (request.url?.endsWith("/rss")) response.writeHead(203).end(channel(latest));
      else response.writeHead(404).end();
    });
    vi.stubEnv("NITTER_BASE_URLS", origin);
    const db = await openReaders(8);
    const first = await previewFeed(db.feeds, 1, FEED_URL);
    expect(first.articles.map((post) => post.url)).toEqual([link(1)]);
    latest = item(2, 60);
    for (let reader = 2; reader <= 8; reader++) await previewFeed(db.feeds, reader, FEED_URL);
    const repeated = await previewFeed(db.feeds, 8, FEED_URL);
    expect(repeated.articles.map((post) => post.url)).toEqual([link(2)]);

    const saved = db.feeds.createFeed(1, { feedUrl: first.feedUrl });
    expect(saved.lastHttpStatus).toBe(203);
    const { articles } = db.articles.listArticlePage(1, { state: "all" });
    expect(articles.map((post) => post.url)).toEqual([link(1)]);
  });

  it("uses both timelines once and applies each reader's choices to the shared posts", async () => {
    const self = item(2, 120, "R to @BanTeg: ");
    const reply = item(4, 240, "R to @other: ");
    const timelines: string[] = [];
    const origin = await serve((request, response) => {
      if (request.url?.endsWith("/rss")) timelines.push(request.url);
      if (request.url === "/banteg/with_replies/rss") {
        response.end(
          channel(item(1, 0), self, reply, bareQuote(6, 360, "&#32;"), bareQuote(9, 250)),
        );
      } else if (request.url === new URL(link(9)).pathname) {
        response.end(`<div class="main-thread"><div id="m">
          ${status(postId(9), '<div class="replying-to"><a>@other</a></div>')}</div></div>`);
      } else if (request.url === "/banteg/rss") {
        response.end(
          channel(
            item(2, 120, "Pinned: "),
            item(3, 180, "", quote(80)),
            item(5, 300, "RT by @banteg: "),
            item(7, 420, "", "", "other"),
            item(8, 480, "RT @other: "),
          ),
        );
      } else {
        response.writeHead(404).end();
      }
    });
    vi.stubEnv("NITTER_BASE_URLS", origin);
    const db = await openReaders(4);
    const preview = await previewFeed(db.feeds, 1, `${origin}/banteg/with_replies/rss`);
    expect(preview.feedUrl).toBe(FEED_URL);
    expect(preview.totalArticles).toBe(3);
    expect(preview.articles.map((post) => post.url)).toEqual([link(3), link(2), link(1)]);
    const options = [
      { includeReplies: false, includeRetweets: false },
      { includeReplies: true, includeRetweets: false },
      { includeReplies: false, includeRetweets: true },
      { includeReplies: true, includeRetweets: true },
    ];
    const originals = [link(3), link(2), link(1)];
    const retweets = [link(8), link(7, "other"), link(6), link(5)];
    const feeds = options.map((xPosts, index) => {
      const user = index + 1;
      const feed = db.feeds.createFeed(user, {
        feedUrl: preview.feedUrl,
        ...(index && { xPosts }),
      });
      expect(feed.xPosts).toEqual(xPosts);
      const expected = [
        ...(xPosts.includeRetweets ? retweets : []),
        ...(xPosts.includeReplies ? [link(9), link(4)] : []),
        ...originals,
      ];
      const selected = selectedPreview(preview, feed);
      expect(selected.totalArticles).toBe(expected.length);
      expect(selected.articles.map((post) => post.url)).toEqual(expected.slice(0, 3));
      const articles = db.articles.listArticlePage(user, { state: "all" }).articles;
      expect(articles.map((post) => post.url)).toEqual(expected);
      return db.sources.sourceIdForFeed(feed.id);
    });
    expect(new Set(feeds).size).toBe(1);
    expect(await previewFeed(db.feeds, 2, FEED_URL)).toEqual(preview);
    expect(timelines).toEqual(["/banteg/with_replies/rss", "/banteg/rss"]);
  });

  it.each(["/banteg/rss", "/banteg/with_replies/rss"])(
    "delivers the thread when %s is unavailable",
    async (failed) => {
      const origin = await serve((req, res) => {
        if (req.url === failed) res.writeHead(403).end();
        else if (req.url?.endsWith("/rss"))
          res.end(channel(item(1, 0), item(2, 20, "R to @banteg: ")));
        else res.end("<title>Prove you are human</title>");
      });
      vi.stubEnv("NITTER_BASE_URLS", origin);
      const { database, refresh } = readerWithRefresh();
      const feed = database.feeds.createFeed(1, { feedUrl: FEED_URL });
      refresh.request([feed.id]);
      await refresh.waitForIdle();
      expect(database.feeds.getFeed(1, feed.id)?.lastError).toBeNull();
      const { articles } = database.articles.listArticlePage(1, { state: "all" });
      expect(articles.map((post) => post.url)).toEqual([link(2), link(1)]);
    },
  );

  it("delivers a recent retweet of an old post in timeline order with its original date", async () => {
    // @naval reposted a June 2025 post between two updates in December 2026.
    // RSS dates the post, not the retweet. The other tab still has the original.
    const day = 86400;
    const original = item(1, -520 * day);
    const recent = Array.from({ length: 11 }, (_, i) => item(20 - i, (30 - i) * day));
    const origin = await serve((req, res) => {
      if (req.url === "/banteg/with_replies/rss") {
        res.end(
          channel(
            ...recent.slice(0, 1),
            item(1, -520 * day, "RT by @banteg: "),
            ...recent.slice(1),
          ),
        );
      } else if (req.url === "/banteg/rss") res.end(channel(...recent, original));
      else res.writeHead(404).end();
    });
    const db = await openReaders(3);
    const xPosts = { includeReplies: false, includeRetweets: true };
    const feed = createReaderFeed(db, "banteg", FEED_URL);
    db.feeds.updateFeed(1, feed.id, { xPosts });
    await refreshTimeline(db, feed.id, origin);
    db.feeds.createFeed(2, { feedUrl: FEED_URL, xPosts });
    db.feeds.createFeed(3, { feedUrl: FEED_URL });
    const latest = (userId: number) =>
      db.articles.listArticlePage(userId, { state: "all" }).articles;
    const firstThree = [link(20), link(1), link(19)];
    for (const userId of [1, 2]) {
      const posts = latest(userId);
      expect(posts.slice(0, 3).map((article) => article.url)).toEqual(firstThree);
      expect(posts[1]).toMatchObject({
        xPostKind: "repost",
        publishedAt: "2025-06-29T00:00:00.000Z",
      });
    }
    expect(latest(2)).toHaveLength(10);
    expect(latest(3).map((post) => post.url)).toEqual(
      recent.slice(0, 10).map((_, i) => link(20 - i)),
    );
    const preview = selectedPreview(await previewFeed(db.feeds, 2, FEED_URL), { xPosts });
    expect(preview.articles.map((article) => article.url)).toEqual(firstThree);
    expect(preview.articles[1]?.publishedAt).toBe("2025-06-29T00:00:00.000Z");
  });

  it("applies changed choices to future arrivals without replaying old replies or losing saved posts", async () => {
    const initial = item(1, 0);
    let content = channel(initial);
    const origin = await serve((req, res) => {
      if (req.url?.endsWith("/rss")) res.end(content);
      else res.writeHead(404).end();
    });
    const db = openReader();
    const feed = createReaderFeed(db, "banteg", FEED_URL);
    const refresh = async (...items: string[]) => {
      content = channel(initial, ...items);
      await refreshTimeline(db, feed.id, origin);
      return db.articles.listArticlePage(1, { state: "all" }).articles;
    };
    const previous = [item(2, 120, "R to @other: "), item(3, 200, "RT by @banteg: ")];
    expect(await refresh(...previous)).toHaveLength(1);
    db.feeds.updateFeed(1, feed.id, { xPosts: { includeReplies: true, includeRetweets: true } });
    const rows = await refresh(
      ...previous,
      item(4, 290, "R to @other: "),
      item(5, 410, "RT by @banteg: "),
    );
    expect(rows.map((row) => row.url)).toEqual([link(5), link(4), link(1)]);
    const retweet = rows[0];
    if (!retweet) throw new Error("Expected a retweet");
    db.articles.updateArticleState(1, retweet.id, { isRead: true, isSaved: true });
    db.feeds.updateFeed(1, feed.id, { xPosts: { includeReplies: false, includeRetweets: false } });
    const later = await refresh(
      item(6, 480, "R to @other: "),
      item(7, 500, "RT by @banteg: "),
      item(8, 600),
    );
    expect(later.map((row) => row.url)).toEqual([link(8), link(5), link(4), link(1)]);
    expect(db.articles.getArticle(1, retweet.id)).toMatchObject({ isRead: true, isSaved: true });
  });

  it("recovers both ends of a day-long thread and keeps its start past the ten-post cutoff", async () => {
    // Publication order from a real conversation. Only the ninth post made
    // it into this RSS sample. An unrelated post arrived a minute earlier.
    const ids = [
      "1904714607047893189",
      "1904719947722305601",
      "1904720037560168718",
      "1904720079373115857",
      "1904723593486856593",
      "1904723638214934641",
      "1904723725330620446",
      "1904723767000981574",
      "1904726568024326359",
      "1904935433059893525",
      "1904974671898132874",
      "1905065649346425081",
    ] as const;
    const url = (id: string) => `https://x.com/banteg/status/${id}#m`;
    const media = `<div class="attachments"><a class="still-image" href="/pic/media%2Fart.jpg"></a></div>`;
    const video = `<div class="attachments"><video poster="/pic/media%2Fframe.jpg"></video></div>`;
    const quoted = `<div class="quote"><a class="quote-link" href="/other/status/999#m"></a>
        <span class="username">@other</span><div class="quote-text">Quoted post</div></div>`;
    const earlier = `<div class="main-thread">
      <div class="before-tweet">${status(ids[0], media)}${status(ids[1])}</div>
      <div id="m">${status(ids[2])}</div></div>`;
    const page = `<div class="main-thread">
      <div class="before-tweet">
        <div class="timeline-item more-replies earlier-replies"><a href="${url(ids[2])}">earlier replies</a></div>
        ${ids
          .slice(2, 8)
          .map((id) => status(id))
          .join("")}</div>
      <div id="m">${status(ids[8])}</div>
      <div class="after-tweet">${status(ids[9], quoted)}${status(ids[10], video)}
        <div class="timeline-item more-replies"><a href="${url(ids[10])}">more replies</a></div>
      </div></div>`;
    const later = `<div class="main-thread">
      <div id="m">${status(ids[10], video)}</div>
      <div class="after-tweet">${status(ids[11])}
        ${status("222", '<div class="replying-to"><a>@other</a></div>')}</div>
      </div><div class="replies">${status("333")}</div>`;
    const post = (id: string, time: string, title: string) =>
      `<item><link>${url(id)}</link><title>${title}</title><pubDate>Wed, 26 Mar 2025 ${time} GMT</pubDate>
        <description>From RSS</description></item>`;
    const unrelated = "1904726200000000000";
    const xml = channel(
      post(ids[8], "02:46:16", "R to @banteg: Image"),
      post(unrelated, "02:45:16", "Different subject"),
      post("111", "01:00:00", "Before the thread"),
    );
    const origin = await serve((request, reply) => {
      if (request.url?.endsWith("/rss")) reply.end(xml);
      else if (request.url?.endsWith(ids[8])) reply.end(page);
      else if (request.url?.endsWith(ids[2])) reply.end(earlier);
      else if (request.url?.endsWith(ids[10])) reply.end(later);
      else reply.writeHead(404).end();
    });
    const parsed = await fetchXFeed(FEED_URL, 2000, new PublisherClient(fetch), [origin]);
    const byId = new Map(parsed.articles.map((article) => [article.externalId, article]));
    expect(parsed.articles).toHaveLength(14);
    expect(byId.get(ids[0])).toMatchObject({
      publishedAt: "2025-03-26T01:58:44.863Z",
      imageUrl: "https://pbs.twimg.com/media/art.jpg",
    });
    expect(byId.get(ids[8])?.summary).toBe("From RSS");
    expect(byId.get(ids[9])?.xQuotedId).toBe("999");
    expect(byId.get(ids[9])?.summary).toContain(
      "@other Quoted post — https://x.com/other/status/999#m",
    );
    expect(xVideoPostIds(url(ids[10]), byId.get(ids[10])?.feedContentHtml)).toEqual([ids[10]]);
    const db = openReader();
    db.settings.updateSettings(1, { ordering: "balanced" });
    const feed = db.feeds.createFeed(1, { feedUrl: FEED_URL });
    completeFeedRefresh(db, feed.id, { httpStatus: 200, etag: null, parsed });
    const rows = db.articles.listArticlePage(1, { state: "unread" }).articles;
    expect(rows.map((row) => row.url)).toEqual([...ids.map(url), url(unrelated)]);
    expect(rows.slice(0, 12).every((row) => row.storyId === rows[0]?.id)).toBe(true);
    expect(rows[12]?.storyId).toBeUndefined();
  });

  it("restores a missing update and groups the thread when the conversation returns", async () => {
    // Like a live event on @NASA, the updates span hours. Newer posts put
    // the start beyond the initial cutoff and other participants are tagged.
    const updates = Array.from({ length: 8 }, (_, i) =>
      item(i + 1, i * 3600, i ? "R to @banteg: " : ""),
    );
    const newer = [9, 10, 11, 12].map((id) => item(id, id * 3600));
    const page = (last: number) => `<div class="main-thread"><div class="before-tweet">
        ${updates
          .slice(0, last - 1)
          .map((_, i) => status(postId(i + 1)))
          .join("")}
      </div><div id="m">${status(postId(last), '<div class="replying-to"><a>@guest</a></div>')}</div></div>`;
    const continuation = (previous: number, last: number) => `<div class="main-thread">
      <div class="before-tweet">${status(postId(previous))}</div>
      <div id="m">${status(postId(last))}</div></div>`;
    let available = false;
    // The title on a bare quote gives no indication that it's a self-reply.
    let entries = [...updates.with(3, bareQuote(4, 3 * 3600)), ...newer];
    const origin = await serve((req, res) => {
      if (req.url?.endsWith("/rss")) res.end(channel(...entries));
      else if (available && req.url === new URL(link(8)).pathname) res.end(page(8));
      else if (available && req.url === new URL(link(5)).pathname) res.end(page(5));
      else if (req.url === new URL(link(13)).pathname) res.end(continuation(8, 13));
      else if (req.url === new URL(link(14)).pathname) res.end(continuation(13, 14));
      else res.writeHead(404).end();
    });
    const db = await openReaders(2);
    const feed = db.feeds.createFeed(1, { feedUrl: FEED_URL });
    async function refresh() {
      await refreshTimeline(db, feed.id, origin);
      return db.articles.listArticlePage(1, { state: "unread" }).articles;
    }
    const partial = await refresh();
    expect(partial.map((row) => row.url)).toEqual(
      [12, 11, 10, 9, 8, 7, 6, 5, 3, 2, 1].map((id) => link(id)),
    );
    available = true;
    const articles = await refresh();
    const thread = articles.filter((article) => article.storyId !== undefined);
    expect(thread.map((article) => article.url)).toEqual(updates.map((_, i) => link(i + 1)));
    expect(new Set(thread.map((article) => article.storyId)).size).toBe(1);

    // A mirror subsequently returns only part of the verified thread.
    // Keep the thread for a new reader until it leaves the timeline.
    const preview = async () => {
      await refresh();
      return previewFeed(db.feeds, 1, FEED_URL);
    };
    entries = updates.slice(0, 5);
    // Both the conversation page and the timeline stop at post five.
    expect(await preview()).toMatchObject({
      totalArticles: 8,
      articles: [{ url: link(1), xThreadSize: 8 }],
    });
    available = false;
    entries = updates.slice(0, 4);
    expect(await preview()).toMatchObject({
      totalArticles: 8,
      articles: [{ url: link(1), xThreadSize: 8 }],
    });
    // Two new pages each overlap the preceding page by one post. The
    // timeline no longer lists the original or any of the first eight posts.
    entries = [item(13, 13 * 3600), item(14, 14 * 3600)];
    const continued = await preview();
    expect(continued.totalArticles).toBe(10);
    expect(continued.articles).toMatchObject([{ url: link(1), xThreadSize: 10 }]);
    db.feeds.createFeed(2, { feedUrl: FEED_URL });
    const delivered = db.articles.listArticlePage(2, { state: "unread" }).articles;
    expect(delivered.map((part) => part.url)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 13, 14].map((id) => link(id)),
    );
    expect(delivered.every((part) => part.storyId === delivered[0]?.id)).toBe(true);

    entries = newer;
    expect((await preview()).totalArticles).toBe(4);

    // After leaving the timeline the thread can return, but the original
    // readers' older copies no longer belong in the public preview.
    entries = [item(13, 13 * 3600), item(14, 14 * 3600)];
    expect(await preview()).toMatchObject({
      totalArticles: 3,
      articles: [{ url: link(8), xThreadSize: 3 }],
    });
  });

  it("repairs an older cutoff for a reader still partway through a thread", async () => {
    const posts = Array.from({ length: 12 }, (_, i) => item(i + 1, i * 120));
    let available = false;
    const origin = await serve((req, res) => {
      if (req.url?.endsWith("/rss")) res.end(channel(...posts));
      else if (available && req.url === new URL(link(12)).pathname) {
        res.end(`<div class="main-thread"><div class="before-tweet">
          ${posts
            .slice(0, -1)
            .map((_, i) => status(postId(i + 1)))
            .join("")}
          </div><div id="m">${status(postId(12))}</div></div>`);
      } else res.writeHead(404).end();
    });
    const db = await openReaders(2);
    const feed = db.feeds.createFeed(1, { feedUrl: FEED_URL });
    const refresh = () => refreshTimeline(db, feed.id, origin);
    await refresh();
    db.feeds.createFeed(2, { feedUrl: FEED_URL });
    const unread = (user: number) =>
      db.articles.listArticlePage(user, { state: "unread" }).articles;
    expect(unread(1)).toHaveLength(10);
    for (const article of unread(2)) {
      db.articles.updateArticleState(2, article.id, { isRead: true });
    }
    available = true;
    await refresh();
    expect(unread(1).map((row) => row.url)).toEqual(posts.map((_, i) => link(i + 1)));
    expect(unread(2)).toHaveLength(0);
  });

  it("brings in the skipped original with a self-reply missing from both timelines", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    cleanups.push(() => {
      vi.useRealTimers();
    });
    const root = "2135235886707003500";
    const reply = "2135236037689356496";
    const url = (id: string) => `https://x.com/banteg/status/${id}#m`;
    const posts = channel(
      item(10, 30 * 86400 + 3600, "R to @guest: "),
      ...Array.from({ length: 9 }, (_, i) => item(i + 1, (22 + i) * 86400)),
      `<item><link>${url(root)}</link><title>A walkthrough</title>
        <pubDate>Tue, 22 Dec 2026 04:48:00 GMT</pubDate></item>`,
    );
    let available = false;
    const origin = await serve((req, res) => {
      if (req.url?.endsWith("/rss")) res.end(posts);
      else if (available && req.url?.endsWith(root))
        res.end(`<div class="main-thread"><div id="m">${status(root)}</div>
          <div class="after-tweet">${status(reply)}</div></div>`);
      else res.writeHead(404).end();
    });
    const db = openReader();
    // The tenth original falls outside this reader's first ten matches.
    const feed = db.feeds.createFeed(1, {
      feedUrl: FEED_URL,
      xPosts: { includeReplies: true, includeRetweets: false },
    });
    const refresh = async () => {
      await refreshTimeline(db, feed.id, origin);
      return db.articles.listArticlePage(1, { state: "unread" }).articles;
    };
    const initial = await refresh();
    expect(initial.map((post) => post.url)).toEqual(
      Array.from({ length: 10 }, (_, i) => link(10 - i)),
    );
    available = true;
    const updated = await refresh();
    expect(updated.slice(10).map((post) => post.url)).toEqual([url(root), url(reply)]);
    expect(updated[11]?.storyId).toBe(updated[10]?.id);
    expect(await refresh()).toHaveLength(12);
  });

  it("includes the beginning of a self-reply chain when only RSS is available", async () => {
    const posts = Array.from({ length: 12 }, (_, i) =>
      item(i + 1, i * 90, i ? "R to @banteg: " : ""),
    );
    const origin = await serve((req, res) => {
      if (req.url?.endsWith("/rss")) res.end(channel(...posts));
      else res.writeHead(404).end();
    });
    const db = openReader();
    const feed = db.feeds.createFeed(1, { feedUrl: FEED_URL });
    await refreshTimeline(db, feed.id, origin);
    const rows = db.articles.listArticlePage(1, { state: "unread" }).articles;
    expect(rows.map((row) => row.url)).toEqual(posts.map((_, i) => link(i + 1)));
  });

  async function timeline(...items: string[]) {
    let content = "";
    const origin = await serve((_request, response) => response.end(content));
    const db = openReader();
    db.settings.updateSettings(1, { ordering: "balanced" });
    const feed = createReaderFeed(db, "banteg", FEED_URL);
    db.feeds.updateFeed(1, feed.id, { xPosts: { includeReplies: true, includeRetweets: true } });
    const refresh = async (...posts: string[]) => {
      content = channel(...posts);
      await refreshTimeline(db, feed.id, origin);
    };
    await refresh(...items);
    const unread = () => db.articles.listArticlePage(1, { state: "unread" }).articles;
    return { db, refresh, unread };
  }

  it("orders individual X posts from the same RSS second in both reading directions", async () => {
    const urls = ["2138304075527819440", "2138304078568693807"].map(
      (id) => `https://x.com/banteg/status/${id}#m`,
    );
    const { db, unread } = await timeline(
      ...urls.map(
        (url) => `<item><link>${url}</link><pubDate>Wed, 30 Dec 2026 15:59:54 GMT</pubDate>
        <description>Update</description></item>`,
      ),
    );
    db.settings.updateSettings(1, { groupRelatedArticles: false, sortDirection: "oldest" });
    expect(unread().map((row) => row.url)).toEqual(urls);
    db.settings.updateSettings(1, { sortDirection: "newest" });
    expect(unread().map((row) => row.url)).toEqual(urls.toReversed());
  });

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

  it("counts undated posts separately toward the two-story feed preview", async () => {
    const { db, unread } = await timeline(
      item(1, null),
      item(2, null, "R to @banteg: "),
      item(3, null),
    );
    const preview = db.articles.listArticlePage(1, { state: "unread", groupBy: "feed" });
    expect(preview.articles.map((row) => row.url)).toEqual([link(3), link(2)]);
    expect(unread().map((row) => row.url)).toEqual([link(3), link(2), link(1)]);
  });
});
