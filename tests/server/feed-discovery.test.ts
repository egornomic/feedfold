import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { discoverFeed } from "../../src/server/feed-discovery.js";
import { xTimeline } from "../../src/shared/x.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function rss(baseUrl: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>The Example Pond</title><link>${baseUrl}/</link><description>Example feed</description>
    <item><guid>one</guid><title>First entry</title><link>${baseUrl}/first</link>
      <author>Ada</author><pubDate>Wed, 15 Jul 2026 12:00:00 GMT</pubDate>
      <description><![CDATA[<p>A useful first summary.</p>]]></description></item>
    <item><guid>two</guid><title>Second entry</title><link>${baseUrl}/second</link></item>
    <item><guid>three</guid><title>Third entry</title><link>${baseUrl}/third</link></item>
    <item><guid>four</guid><title>Fourth entry</title><link>${baseUrl}/fourth</link></item>
  </channel></rss>`;
}

describe("feed discovery", () => {
  it.each([
    ["/author", "/author.atom"],
    ["/research/updates/", "/research/updates.atom"],
    [
      "/journal/2026/winter/articles?topic=space#top",
      "/journal/2026/winter/articles.atom?topic=space",
    ],
  ])("finds a page's own Atom feed before the site-wide feed at %s", async (page, atom) => {
    const server = createServer((request, response) => {
      if (request.url === atom) {
        response.writeHead(200, { "Content-Type": "application/atom+xml" }).end(
          `<feed xmlns="http://www.w3.org/2005/Atom"><title>Updates</title>
            <entry><title>Winter</title><id>winter</id></entry></feed>`,
        );
      } else if (request.url === "/feed") {
        response.end(rss(baseUrl));
      } else {
        response.writeHead(200, { "Content-Type": "text/html" }).end("<title>Updates</title>");
      }
    });
    const baseUrl = await listen(server);

    await expect(discoverFeed(baseUrl + page, 2_000, fetch)).resolves.toMatchObject({
      kind: "published",
      preview: { feedUrl: baseUrl + atom, title: "Updates", totalArticles: 1 },
    });
  });

  it("uses the publisher's advertised feed before guessing a page address", async () => {
    const requested: string[] = [];
    const server = createServer((request, response) => {
      requested.push(request.url ?? "");
      if (request.url === "/journal") {
        response
          .writeHead(200, { "Content-Type": "text/html" })
          .end('<link rel="alternate" type="application/rss+xml" href="/editions">');
      } else {
        response.end(rss(baseUrl));
      }
    });
    const baseUrl = await listen(server);

    await expect(discoverFeed(`${baseUrl}/journal`, 2_000, fetch)).resolves.toMatchObject({
      kind: "published",
      preview: { feedUrl: `${baseUrl}/editions` },
    });
    expect(requested).toEqual(["/journal", "/editions"]);
  });

  it("gives X timelines a stable feed address", () => {
    expect(xTimeline("https://x.com/banteg")?.feedUrl).toBe("https://x.com/banteg/rss");
    expect(xTimeline("https://x.com/banteg/rss#latest")?.feedUrl).toBe("https://x.com/banteg/rss");
    expect(xTimeline("https://x.com/banteg/media?filter=videos")?.feedUrl).toBe(
      "https://x.com/banteg/media/rss?filter=videos",
    );
    expect(xTimeline("https://x.com/banteg/status/123")).toBeNull();
    expect(xTimeline("https://x.com/rss")?.feedUrl).toBe("https://x.com/rss/rss");
    expect(xTimeline("https://example.com/banteg")).toBeNull();
  });

  it("previews direct feeds and detects feeds from both linked pages and site roots", async () => {
    let baseUrl = "";
    const requestedPaths: string[] = [];
    const server = createServer((request, response) => {
      requestedPaths.push(request.url ?? "");
      if (request.url === "/rss.xml" || request.url === "/direct.xml") {
        response.writeHead(200, { "Content-Type": "application/rss+xml" });
        response.end(rss(baseUrl));
        return;
      }
      if (request.url === "/posts") {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(
          '<!doctype html><title>Posts</title><a href="/output-feedback">Feedback</a><a href="/rss.xml">rss</a>',
        );
        return;
      }
      if (request.url === "/") {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end("<!doctype html><title>Home</title><p>No feed link in this page.</p>");
        return;
      }
      response.writeHead(404).end();
    });
    baseUrl = await listen(server);

    const linkedResult = await discoverFeed(`${baseUrl}/posts`, 2_000, fetch);
    expect(linkedResult.kind).toBe("published");
    if (linkedResult.kind !== "published") throw new Error("Expected a published feed");
    const linked = linkedResult.preview;
    expect(linked).toMatchObject({
      feedUrl: `${baseUrl}/rss.xml`,
      title: "The Example Pond",
      siteUrl: `${baseUrl}/`,
      totalArticles: 4,
    });
    expect(linked.articles[0]).toMatchObject({
      title: "First entry",
      url: `${baseUrl}/first`,
      author: "Ada",
      publishedAt: "2026-07-15T12:00:00.000Z",
      summary: "A useful first summary.",
    });
    expect(linked.articles).toHaveLength(3);
    expect(requestedPaths).not.toContain("/output-feedback");

    const fromRoot = await discoverFeed(baseUrl, 2_000, fetch);
    expect(fromRoot.kind === "published" ? fromRoot.preview.feedUrl : null).toBe(
      `${baseUrl}/rss.xml`,
    );
    expect(requestedPaths).toContain("/feed");

    const direct = await discoverFeed(`${baseUrl}/direct.xml`, 2_000, fetch);
    expect(direct).toMatchObject({
      kind: "published",
      preview: { feedUrl: `${baseUrl}/direct.xml`, title: "The Example Pond" },
    });
  });

  it("offers a web feed when a reachable HTML page has no published feed", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<!doctype html><title>No feed here</title><p>Regular page content.</p>");
    });
    const baseUrl = await listen(server);

    await expect(discoverFeed(baseUrl, 2_000, fetch)).resolves.toEqual({
      kind: "web_page",
      pageUrl: `${baseUrl}/`,
      title: "No feed here",
    });
  });

  it("rejects private discovery targets before sending a request", async () => {
    let hits = 0;
    const server = createServer((_request, response) => {
      hits += 1;
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<!doctype html><title>Private page</title>");
    });
    const baseUrl = await listen(server);

    await expect(discoverFeed(baseUrl, 2_000)).rejects.toMatchObject({ kind: "inaccessible" });
    expect(hits).toBe(0);
  });

  it.each(["declared", "chunked", "compressed"])(
    "rejects oversized %s feeds while ordinary feeds remain readable",
    async (encoding) => {
      const oversized = `<rss version="2.0"><channel><title>Large feed</title>
        <description>${"a".repeat(10 * 1024 * 1024)}</description></channel></rss>`;
      const server = createServer((request, response) => {
        response.setHeader("Content-Type", "application/rss+xml");
        if (request.url === "/ordinary") {
          response.end(rss("https://example.com"));
        } else if (encoding === "compressed") {
          const compressed = gzipSync(oversized);
          response.setHeader("Content-Encoding", "gzip");
          response.setHeader("Content-Length", compressed.length);
          response.end(compressed);
        } else if (encoding === "declared") {
          response.setHeader("Content-Length", Buffer.byteLength(oversized));
          response.end(oversized);
        } else {
          response.write(oversized);
          response.end();
        }
      });
      const baseUrl = await listen(server);
      await expect(discoverFeed(`${baseUrl}/oversized`, 5_000, fetch)).rejects.toMatchObject({
        status: 422,
        code: "unsupported_content",
      });
      await expect(discoverFeed(`${baseUrl}/ordinary`, 2_000, fetch)).resolves.toMatchObject({
        kind: "published",
        preview: { title: "The Example Pond", totalArticles: 4 },
      });
    },
  );

  it.each([
    { scenario: "advertised feed links", oversizedPath: "/large.xml", feedPath: "/published.xml" },
    { scenario: "common feed paths", oversizedPath: "/feed", feedPath: "/rss.xml" },
    { scenario: "no published feed", oversizedPath: "/feed", feedPath: null },
  ])(
    "continues discovery past oversized sources with $scenario",
    async ({ oversizedPath, feedPath }) => {
      const oversized = gzipSync(`<!doctype html><p>${"a".repeat(10 * 1024 * 1024)}</p>`);
      const requestedPaths: string[] = [];
      let baseUrl = "";
      const server = createServer((request, response) => {
        requestedPaths.push(request.url ?? "");
        if (request.url === "/") {
          response.setHeader("Content-Type", "text/html");
          const links =
            oversizedPath === "/large.xml"
              ? `<link rel="alternate" type="application/rss+xml" href="${oversizedPath}">
             <link rel="alternate" type="application/rss+xml" href="${feedPath}">`
              : "";
          response.end(`<!doctype html><title>Example site</title>${links}`);
        } else if (request.url === oversizedPath) {
          response.writeHead(200, {
            "Content-Type": "text/html",
            "Content-Encoding": "gzip",
            "Content-Length": oversized.length,
          });
          response.end(oversized);
        } else if (request.url === feedPath) {
          response.setHeader("Content-Type", "application/rss+xml");
          response.end(rss(baseUrl));
        } else {
          response.writeHead(404).end();
        }
      });
      baseUrl = await listen(server);

      const result = await discoverFeed(baseUrl, 5_000, fetch);
      expect(requestedPaths).toContain(oversizedPath);
      if (feedPath) {
        expect(result).toMatchObject({
          kind: "published",
          preview: {
            feedUrl: `${baseUrl}${feedPath}`,
            title: "The Example Pond",
            totalArticles: 4,
          },
        });
      } else {
        expect(result).toEqual({ kind: "web_page", pageUrl: `${baseUrl}/`, title: "Example site" });
      }
    },
  );
});
