import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { JSDOM } from "jsdom";
import katex from "katex";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/server/app.js";
import { youtubeMediaFromUrl } from "../../src/server/article-media.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { ExtractionQueue, extractArticle } from "../../src/server/features/extraction/queue.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import type { ParsedFeed } from "../../src/server/features/shared.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import { completeFeedRefresh } from "../helpers/feeds.js";

const cleanups: Array<() => Promise<void> | void> = [];
const TEST_USER_ID = 1;
const TEST_ACCOUNT = { username: "reader", password: "test-password" };

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function temporaryDatabase(): Promise<AppDatabase> {
  const directory = await mkdtemp(join(tmpdir(), "feedfold-test-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return new AppDatabase(join(directory, "feedfold.db"));
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

describe("feed refresh and full-text extraction", () => {
  it("rejects oversized feed refreshes and recovers when the publisher returns a normal feed", async () => {
    let oversized = true;
    const server = createServer((_request, response) => {
      const content = oversized ? "a".repeat(10 * 1024 * 1024) : "Ordinary article content";
      const source = `<rss version="2.0"><channel><title>Publisher</title>
        <item><guid>one</guid><title>Recovered entry</title><description>${content}</description>
        </item></channel></rss>`;
      response.writeHead(200, {
        "Content-Type": "application/rss+xml",
        "Content-Encoding": "gzip",
      });
      response.end(gzipSync(source));
    });
    const feedUrl = await listen(server);
    const database = await temporaryDatabase();
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        5_000,
        undefined,
        fetch,
      ),
      1,
    );
    cleanups.push(async () => {
      await refresh.stop();
      database.close();
    });
    const feed = database.feeds.createFeed(TEST_USER_ID, { feedUrl });

    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
      lastErrorKind: "unsupported_content",
    });
    expect(database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles).toEqual([]);

    oversized = false;
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(database.feeds.getFeed(TEST_USER_ID, feed.id)).toMatchObject({
      lastErrorKind: null,
    });
    expect(
      database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles,
    ).toMatchObject([{ title: "Recovered entry" }]);
  });

  it("preserves publisher math when extracting a full article over HTTP", async () => {
    const inline = "f(x)=x^2";
    const display = String.raw`\int_0^1 x^2\,dx=\frac{1}{3}`;
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<html><head><title>Calculus</title></head><body><article>
        <h1>Calculus</h1><p>The function is ${katex.renderToString(inline)}.</p>
        <p>${katex.renderToString(display, { displayMode: true })}</p>
        <p>The fundamental theorem connects derivatives and integrals. Evaluating the
        antiderivative at the endpoints gives the area under this continuous curve.</p>
        </article></body></html>`);
    });
    const baseUrl = await listen(server);
    const outcome = await extractArticle({ id: 1, url: baseUrl }, 2_000, fetch);
    expect(outcome.status).toBe("complete");
    const text = JSDOM.fragment(outcome.contentHtml ?? "").textContent;
    expect(text).toContain(`The function is \\(${inline}\\).`);
    expect(text).toContain(`\\[${display}\\]`);
    expect(text?.match(/f\(x\)/g)).toHaveLength(1);
  });

  it("keeps link-heavy notes in order and restores referenced notes from the footer", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<html><head><title>Measurements</title></head><body>
        <article><h1>Measurements</h1>
          <p>These observations are from the field guide<a id="where" href="#detail">1</a>.
          We collected data<a id="values" href="#data">2</a> at the same time each day<a id="when" href="#time">3</a>.
          See the appendix<sup><a href="#appendix">4</a></sup>.</p>
          ${"<p>The team collected measurements along the shoreline, from early morning to late afternoon.</p>".repeat(6)}
          <div><a id="detail" href="#where">1</a><p>We used the edition published in 2024.</p></div>
          <div><a id="data" href="#values">2</a><div><p>See <a href="/table">the original table</a>.</p></div></div>
          <div><a id="time" href="#when">3</a><p>All times in the table are local to the observation site.</p></div>
        </article>
        <footer><ol><li id="appendix">Appendix A lists the instruments.</li></ol>
          <p>Unrelated footer text.</p>
        </footer></body></html>`);
    });
    const url = await listen(server);
    const outcome = await extractArticle({ id: 1, url }, 2_000, fetch);
    expect(outcome.status).toBe("complete");
    const content = JSDOM.fragment(outcome.contentHtml ?? "");
    expect(content.textContent).not.toContain("Unrelated footer text.");
    expect(
      [...content.querySelectorAll("[data-reader-note]")].map((note) => note.textContent),
    ).toEqual([
      expect.stringContaining("edition published in 2024"),
      expect.stringContaining("the original table"),
      expect.stringContaining("local to the observation site"),
      "Appendix A lists the instruments.",
    ]);
    expect(content.querySelector(`a[href="${url}/table"]`)?.textContent).toBe("the original table");
  });

  it("limits initial subscriptions to 10 articles and delivers newly qualifying older entries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-12T12:00:00Z"));
    cleanups.push(() => {
      vi.useRealTimers();
    });
    let latestArticle = 12;
    let includeOlderArticle = false;
    const lastModified = "Sun, 12 Jul 2026 00:00:00 GMT";
    const server = createServer((request, response) => {
      if (request.headers["if-modified-since"] === lastModified) {
        response.writeHead(304).end();
        return;
      }
      const items = Array.from({ length: latestArticle }, (_, index) => index + 1)
        .map(
          (article) => `<item>
            <guid>article-${article}</guid>
            <title>Article ${article}</title>
            <link>https://example.test/articles/${article}</link>
            <pubDate>${new Date(Date.UTC(2026, 6, article)).toUTCString()}</pubDate>
          </item>`,
        )
        .join("");
      response.writeHead(200, {
        "Content-Type": "application/rss+xml",
        "Last-Modified": lastModified,
      });
      response.end(`<?xml version="1.0"?><rss version="2.0"><channel>
        <title>Busy feed</title><link>https://example.test/</link><description>Updates</description>
        ${items}
        ${includeOlderArticle ? "<item><guid>older</guid><title>Newly qualifying older article</title><pubDate>Tue, 30 Jun 2026 00:00:00 GMT</pubDate></item>" : ""}
      </channel></rss>`);
    });
    const feedUrl = await listen(server);
    const database = await temporaryDatabase();
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        2_000,
        undefined,
        fetch,
      ),
      1,
    );
    cleanups.push(async () => {
      await refresh.stop();
      database.close();
    });

    const feed = database.feeds.createFeed(TEST_USER_ID, { feedUrl });
    refresh.request([feed.id]);
    await refresh.waitForIdle();

    const initialArticles = database.articles.listArticlePage(TEST_USER_ID, {
      state: "all",
      feedId: feed.id,
    }).articles;
    expect(initialArticles.map(({ title }) => title)).toEqual(
      Array.from({ length: 10 }, (_, index) => `Article ${12 - index}`),
    );

    includeOlderArticle = true;
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(
      database.articles
        .listArticlePage(TEST_USER_ID, { state: "all", feedId: feed.id })
        .articles.map(({ title }) => title),
    ).toEqual([...initialArticles.map(({ title }) => title), "Newly qualifying older article"]);

    latestArticle = 13;
    refresh.request([feed.id]);
    await refresh.waitForIdle();

    const refreshedArticles = database.articles.listArticlePage(TEST_USER_ID, {
      state: "all",
      feedId: feed.id,
    }).articles;
    expect(refreshedArticles.map(({ title }) => title)).toEqual([
      ...Array.from({ length: 11 }, (_, index) => `Article ${13 - index}`),
      "Newly qualifying older article",
    ]);
  });

  it("shows sanitized feed content until publisher extraction is explicitly requested", async () => {
    let baseUrl = "";
    let feedRequests = 0;
    let articleRequests = 0;
    let missingRequests = 0;
    let conditionalHeader: string | undefined;
    let forceFullResponse = false;
    let revised = false;
    const articleText = Array.from(
      { length: 40 },
      () => "A substantial article paragraph keeps the readability result representative.",
    ).join(" ");
    const server = createServer((request, response) => {
      if (request.url === "/feed") {
        feedRequests += 1;
        conditionalHeader = request.headers["if-none-match"];
        if (conditionalHeader === '"v1"' && !forceFullResponse) {
          response.writeHead(304, { ETag: '"v1"' });
          response.end();
          return;
        }
        response.writeHead(200, {
          "Content-Type": "application/rss+xml",
          ETag: '"v1"',
          "Last-Modified": "Mon, 13 Jul 2026 12:00:00 GMT",
        });
        response.end(`<?xml version="1.0"?>
          <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
            <channel>
              <title>Remote title</title><link>${baseUrl}</link><description>Test feed</description>
              <item><guid>article-1</guid><title>${revised ? "Extract me (corrected)" : "Extract me"}</title><link>${baseUrl}/article</link>
                <description>${revised ? "Corrected feed summary" : "Short feed summary"}</description></item>
              <item><guid>article-2</guid><title>Use fallback</title><link>${baseUrl}/missing</link>
                <content:encoded><![CDATA[<div><p>Complete text supplied by the feed.</p><script>bad()</script></div>]]></content:encoded>
              </item>
            </channel>
          </rss>`);
        return;
      }
      if (request.url === "/article") {
        articleRequests += 1;
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(`<!doctype html><html><head><title>Extract me</title></head><body>
          <article><h1>${revised ? "Corrected article" : "Extract me"}</h1><p>${articleText}</p>
          <a href="/more">Related</a><img src="/image.jpg" alt="Example"><script>bad()</script></article>
        </body></html>`);
        return;
      }
      if (request.url === "/missing") {
        missingRequests += 1;
        response.writeHead(503).end("offline");
        return;
      }
      if (request.url === "/broken") {
        response.writeHead(503).end("offline");
        return;
      }
      if (request.url === "/video") {
        response.writeHead(200, {
          "Content-Type": "video/mp4",
          "Content-Length": "847456566",
        });
        response.end("not article HTML");
        return;
      }
      if (request.url === "/oversized") {
        response.writeHead(200, {
          "Content-Type": "text/html",
          "Content-Length": String(5 * 1024 * 1024 + 1),
        });
        response.end("<p>declared too large</p>");
        return;
      }
      response.writeHead(404).end();
    });
    baseUrl = await listen(server);

    const database = await temporaryDatabase();
    const extraction = new ExtractionQueue(database.extractions, 2, 2_000, fetch);
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        2_000,
        undefined,
        fetch,
      ),
      2,
    );
    const authService = new AuthService(database.auth);
    expect(await authService.register(TEST_ACCOUNT.username, TEST_ACCOUNT.password)).not.toBeNull();
    const app = await createApp({
      ...createApplicationServices({
        credentialCipher: null,
        database,
        extractionQueue: extraction,
        refreshService: refresh,
      }),
      authService,
    });
    cleanups.push(async () => {
      await app.close();
      await Promise.all([refresh.stop(), extraction.stop()]);
      database.close();
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: TEST_ACCOUNT,
    });
    const setCookie = login.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0];

    const media = await extractArticle(
      {
        id: 100,
        url: `${baseUrl}/video`,
      },
      20_000,
      fetch,
    );
    expect(media).toMatchObject({
      status: "failed",
      contentSource: null,
      error: "The source returned video/mp4 instead of an HTML page.",
    });
    const oversized = await extractArticle(
      {
        id: 101,
        url: `${baseUrl}/oversized`,
      },
      20_000,
      fetch,
    );
    expect(oversized).toMatchObject({
      status: "failed",
      contentSource: null,
      error: "The source page is larger than the 5 MiB full-article limit.",
    });

    const feed = database.feeds.createFeed(TEST_USER_ID, { feedUrl: `${baseUrl}/feed` });
    expect(refresh.request([feed.id])).toEqual({ requested: 1, refreshingFeedIds: [feed.id] });
    await refresh.waitForIdle();
    await extraction.waitForIdle();
    expect(articleRequests).toBe(0);
    expect(missingRequests).toBe(0);
    expect(database.extractions.getPendingExtractionIds()).toEqual([]);

    const articles = database.articles
      .listArticlePage(TEST_USER_ID, {
        state: "all",
      })
      .articles.map(({ id }) => database.articles.getArticle(TEST_USER_ID, id));
    expect(articles).toHaveLength(2);
    const extracted = articles.find((article) => article?.title === "Extract me");
    expect(extracted).toMatchObject({
      extractionStatus: "feed",
      contentSource: null,
      contentHtml: null,
    });
    expect(extracted?.feedContentHtml).toContain("Short feed summary");
    if (!extracted) throw new Error("Feed article was not stored");

    const fallback = articles.find((article) => article?.title === "Use fallback");
    expect(fallback).toMatchObject({
      extractionStatus: "feed",
      contentSource: null,
      contentHtml: null,
    });
    expect(fallback?.feedContentHtml).toContain("Complete text supplied by the feed");
    expect(fallback?.feedContentHtml).not.toContain("<script");
    if (!fallback) throw new Error("Fallback article was not stored");

    const extractResponse = await app.inject({
      method: "POST",
      url: `/api/articles/${extracted.id}/extract`,
      headers: { cookie: cookie ?? "" },
    });
    expect(extractResponse.statusCode).toBe(200);
    expect(["pending", "processing"]).toContain(extractResponse.json().extractionStatus);
    await extraction.waitForIdle();
    expect(articleRequests).toBe(1);
    expect(database.articles.getArticle(TEST_USER_ID, extracted.id)).toMatchObject({
      extractionStatus: "complete",
      contentSource: "article",
    });
    const fullContent = database.articles.getArticle(TEST_USER_ID, extracted.id)?.contentHtml;
    expect(fullContent).toContain(`href="${baseUrl}/more"`);
    expect(fullContent).toContain('target="_blank"');
    expect(fullContent).toContain(`src="${baseUrl}/image.jpg"`);
    expect(fullContent).not.toContain("<script");

    const magazineArticle = database.articles
      .listArticlePage(TEST_USER_ID, { state: "all" })
      .articles.find((article) => article.id === extracted.id);
    expect(magazineArticle).toMatchObject({
      extractionStatus: "complete",
      contentHtml: null,
    });
    const cachedResponse = await app.inject({
      method: "POST",
      url: `/api/articles/${extracted.id}/extract`,
      headers: { cookie: cookie ?? "" },
    });
    expect(cachedResponse.statusCode).toBe(200);
    expect(cachedResponse.json()).toMatchObject({
      extractionStatus: "complete",
      contentHtml: expect.stringContaining("A substantial article paragraph"),
    });
    await extraction.waitForIdle();
    expect(articleRequests).toBe(1);

    const failedResponse = await app.inject({
      method: "POST",
      url: `/api/articles/${fallback.id}/extract`,
      headers: { cookie: cookie ?? "" },
    });
    expect(failedResponse.statusCode).toBe(200);
    await extraction.waitForIdle();
    expect(missingRequests).toBe(1);
    expect(database.articles.getArticle(TEST_USER_ID, fallback.id)).toMatchObject({
      extractionStatus: "failed",
      contentHtml: null,
      feedContentHtml: expect.stringContaining("Complete text supplied by the feed"),
      extractionError: "The source page returned HTTP 503.",
    });

    expect(database.feeds.getFeed(TEST_USER_ID, feed.id)?.title).toBe("Remote title");
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(feedRequests).toBe(2);
    expect(conditionalHeader).toBe('"v1"');
    expect(database.feeds.getFeed(TEST_USER_ID, feed.id)?.lastHttpStatus).toBe(304);
    expect(database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles).toHaveLength(
      2,
    );

    database.articles.updateArticleState(TEST_USER_ID, extracted.id, {
      isRead: true,
      isSaved: true,
    });
    forceFullResponse = true;
    revised = true;
    refresh.request([feed.id]);
    await refresh.waitForIdle();
    expect(feedRequests).toBe(3);
    expect(articleRequests).toBe(1);
    expect(database.articles.getArticle(TEST_USER_ID, extracted.id)).toMatchObject({
      title: "Extract me (corrected)",
      summary: "Corrected feed summary",
      isRead: true,
      isSaved: true,
      extractionStatus: "feed",
      contentHtml: null,
    });
    expect(database.articles.getArticle(TEST_USER_ID, extracted.id)?.feedContentHtml).toContain(
      "Corrected feed summary",
    );
    expect(database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles).toHaveLength(
      2,
    );

    const broken = database.feeds.createFeed(TEST_USER_ID, {
      feedUrl: `${baseUrl}/broken`,
      title: "Broken",
    });
    refresh.request([broken.id]);
    await refresh.waitForIdle();
    expect(database.feeds.getFeed(TEST_USER_ID, broken.id)).toMatchObject({
      lastHttpStatus: 503,
      lastSuccessAt: null,
      refreshing: false,
    });
    expect(database.feeds.getFeed(TEST_USER_ID, broken.id)?.lastError).toContain("HTTP 503");
  });

  it.each([
    { path: "/feed/?cat=42", status: 415, kind: "http" },
    { path: "/?feed=rss2&cat=42", status: 415, kind: "http" },
    { path: "/private.xml", status: 403, kind: "inaccessible" },
    { path: "/news.xml", status: 429, kind: "http" },
  ])(
    "keeps the subscription and its articles when $path returns HTTP $status",
    async ({ path, status, kind }) => {
      const requests: string[] = [];
      let blocked = false;
      let description = "How browser checks work";
      const server = createServer((request, response) => {
        requests.push(request.url ?? "");
        if (blocked) {
          response.writeHead(status).end();
          return;
        }
        response.writeHead(200, { "Content-Type": "application/rss+xml" });
        response.end(`<rss version="2.0"><channel><title>Security news</title>
        <item><guid>article</guid><title>Browser checks</title>
          <description>${description}</description>
        </item></channel></rss>`);
      });
      const feedUrl = (await listen(server)) + path;
      const database = await temporaryDatabase();
      const refresh = new FeedRefreshService(
        database.feeds,
        new DefaultFeedSourceLoader(
          (task) => database.feeds.runOutbound(task),
          2_000,
          undefined,
          fetch,
        ),
        1,
      );
      cleanups.push(async () => {
        await refresh.stop();
        database.close();
      });

      const feed = database.feeds.createFeed(TEST_USER_ID, { feedUrl });
      const check = async () => {
        refresh.request([feed.id]);
        await refresh.waitForIdle();
        return database.feeds.getFeed(TEST_USER_ID, feed.id);
      };
      expect(await check()).toMatchObject({
        title: "Security news",
        lastError: null,
        totalCount: 1,
      });
      blocked = true;
      expect(await check()).toMatchObject({
        feedUrl,
        lastHttpStatus: status,
        lastErrorKind: kind,
        totalCount: 1,
      });
      const articles = () =>
        database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles;
      expect(articles()).toMatchObject([{ title: "Browser checks", summary: description }]);
      blocked = false;
      description = "How Imunify360 bot-protection works";
      expect(await check()).toMatchObject({ lastHttpStatus: 200, lastError: null, totalCount: 1 });
      expect(articles()).toMatchObject([{ title: "Browser checks", summary: description }]);
      expect(requests).toEqual([path, path, path]);
    },
  );

  it("stores large feed batches without scheduling publisher extraction", async () => {
    const database = await temporaryDatabase();
    cleanups.push(() => database.close());
    const feed = database.feeds.createFeed(TEST_USER_ID, {
      feedUrl: "https://example.test/feed",
      title: "Batch",
    });
    const parsed: ParsedFeed = {
      title: "Batch",
      siteUrl: "https://example.test",
      articles: Array.from({ length: 125 }, (_, index) => ({
        externalId: `article-${index}`,
        title: `Article ${index}`,
        url: null,
        author: null,
        publishedAt: null,
        summary: "",
        imageUrl: null,
        feedContentHtml: `<p>Readable feed content ${index}</p>`,
      })),
    };
    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
    });
    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed,
    });

    const count = database.connection
      .prepare("SELECT COUNT(*) AS count FROM articles WHERE extraction_status = 'feed'")
      .get() as { count: number };
    expect(count.count).toBe(125);
    expect(database.extractions.getPendingExtractionIds()).toHaveLength(0);

    const firstPage = database.articles.listArticlePage(TEST_USER_ID, { state: "all", limit: 100 });
    expect(firstPage.articles).toHaveLength(100);
    assert(firstPage.nextCursor !== null);
    const secondPage = database.articles.listArticlePage(TEST_USER_ID, {
      cursor: firstPage.nextCursor,
    });
    expect(secondPage.articles).toHaveLength(25);
    expect(secondPage.nextCursor).toBeNull();
    const fullQueue = [...firstPage.articles, ...secondPage.articles];
    expect(new Set(fullQueue.map((article) => article.id)).size).toBe(125);

    const targetIndex = 112;
    const target = fullQueue[targetIndex];
    if (!target) throw new Error("Deep queue target was not stored");
    expect(firstPage.articles.some((article) => article.id === target.id)).toBe(false);

    const anchoredPage = database.articles.listArticlePage(TEST_USER_ID, {
      state: "all",
      limit: 20,
      anchorId: target.id,
    });
    expect(anchoredPage.anchorIndex).toBe(10);
    expect(anchoredPage.articles.map((article) => article.id)).toEqual(
      fullQueue.slice(targetIndex - 10, targetIndex + 10).map((article) => article.id),
    );
    expect(anchoredPage.nextCursor).not.toBeNull();

    database.articles.updateArticleState(TEST_USER_ID, target.id, { isRead: true });
    const unreadAnchoredPage = database.articles.listArticlePage(TEST_USER_ID, {
      state: "unread",
      limit: 20,
      anchorId: target.id,
    });
    expect(unreadAnchoredPage.anchorIndex).toBe(10);
    expect(unreadAnchoredPage.articles[9]?.id).toBe(fullQueue[targetIndex - 1]?.id);
    expect(unreadAnchoredPage.articles[10]?.id).toBe(target.id);
    expect(unreadAnchoredPage.articles[11]?.id).toBe(fullQueue[targetIndex + 1]?.id);
    assert(unreadAnchoredPage.nextCursor !== null);
    const unreadOlderPage = database.articles.listArticlePage(TEST_USER_ID, {
      cursor: unreadAnchoredPage.nextCursor,
    });
    expect(unreadOlderPage.articles.map((article) => article.id)).toEqual(
      fullQueue.slice(targetIndex + 10).map((article) => article.id),
    );
  });

  it("skips exact URL or title duplicates across feeds within the configured window", async () => {
    const database = await temporaryDatabase();
    cleanups.push(() => database.close());
    const authService = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const reader = (await authService.register("reader", "reader-password"))?.user;
    const partner = (await authService.register("partner", "partner-password"))?.user;
    if (!reader || !partner) throw new Error("Expected test accounts");

    const article = (externalId: string, title: string, url: string) => ({
      externalId,
      title,
      url,
      author: null,
      publishedAt: null,
      summary: "",
      imageUrl: null,
      feedContentHtml: null,
    });
    const refreshFeed = (feedId: number, articles: ParsedFeed["articles"]) =>
      completeFeedRefresh(database.feeds, feedId, {
        httpStatus: 200,
        etag: null,
        parsed: { title: "Feed", siteUrl: "https://example.test", articles },
      });
    const sourceFeed = database.feeds.createFeed(reader.id, {
      feedUrl: "https://example.test/source-feed",
    });
    refreshFeed(sourceFeed.id, [
      article("recent-url", "URL source", "https://example.test/shared-url"),
      article("recent-title", "Exact shared title", "https://example.test/title-source"),
      article("two-day-one", "Two-day one-day window", "https://example.test/two-day-one"),
      article("two-day-seven", "Two-day seven-day window", "https://example.test/two-day-seven"),
      article("eight-day-thirty", "Eight-day title", "https://example.test/eight-day"),
      article("empty-source", "", "https://example.test/empty-source"),
    ]);

    const setDiscoveredAge = (externalId: string, days: number) => {
      database.connection
        .prepare(
          `UPDATE feed_articles
           SET delivered_at = ?
           WHERE article_id = (SELECT id FROM articles WHERE external_id = ?)`,
        )
        .run(new Date(Date.now() - days * 24 * 60 * 60 * 1_000).toISOString(), externalId);
    };
    setDiscoveredAge("two-day-one", 2);
    setDiscoveredAge("two-day-seven", 2);
    setDiscoveredAge("eight-day-thirty", 8);

    database.settings.updateSettings(reader.id, { duplicateArticleWindowDays: 1 });
    const oneDayFeed = database.feeds.createFeed(reader.id, {
      feedUrl: "https://example.test/one-day-feed",
    });
    refreshFeed(oneDayFeed.id, [
      article("url-copy", "Different URL-copy title", "https://example.test/shared-url"),
      article("title-copy", "Exact shared title", "https://example.test/title-copy"),
      article("case-copy", "exact shared title", "https://example.test/case-copy"),
      article("two-day-copy", "Two-day one-day window", "https://example.test/two-day-one"),
      article("empty-copy-one", "", "https://example.test/empty-copy-one"),
      article("empty-copy-two", "", "https://example.test/empty-copy-two"),
      article("batch-original", "Same-batch title", "https://example.test/batch-original"),
      article("batch-copy", "Same-batch title", "https://example.test/batch-copy"),
    ]);

    database.settings.updateSettings(reader.id, { duplicateArticleWindowDays: 7 });
    const sevenDayFeed = database.feeds.createFeed(reader.id, {
      feedUrl: "https://example.test/seven-day-feed",
    });
    refreshFeed(sevenDayFeed.id, [
      article("seven-day-copy", "Two-day seven-day window", "https://example.test/two-day-seven"),
      article("seven-day-unique", "Seven-day unique", "https://example.test/seven-day-unique"),
    ]);

    database.settings.updateSettings(reader.id, { duplicateArticleWindowDays: 30 });
    const thirtyDayFeed = database.feeds.createFeed(reader.id, {
      feedUrl: "https://example.test/thirty-day-feed",
    });
    refreshFeed(thirtyDayFeed.id, [
      article("thirty-day-copy", "Eight-day title", "https://example.test/eight-day"),
      article("thirty-day-unique", "Thirty-day unique", "https://example.test/thirty-day-unique"),
    ]);

    const readerArticleIds = database.connection
      .prepare(
        `SELECT articles.external_id
         FROM feed_articles
         JOIN articles ON articles.id = feed_articles.article_id
         JOIN feeds ON feeds.id = feed_articles.feed_id
         WHERE feeds.user_id = ?`,
      )
      .pluck()
      .all(reader.id) as string[];
    expect(readerArticleIds).not.toContain("url-copy");
    expect(readerArticleIds).not.toContain("title-copy");
    expect(readerArticleIds).not.toContain("batch-copy");
    expect(readerArticleIds).not.toContain("seven-day-copy");
    expect(readerArticleIds).not.toContain("thirty-day-copy");
    expect(readerArticleIds).toEqual(
      expect.arrayContaining([
        "case-copy",
        "two-day-copy",
        "empty-copy-one",
        "empty-copy-two",
        "batch-original",
        "seven-day-unique",
        "thirty-day-unique",
      ]),
    );

    const partnerFeed = database.feeds.createFeed(partner.id, {
      feedUrl: "https://example.test/partner-feed",
    });
    refreshFeed(partnerFeed.id, [
      article("partner-copy", "Exact shared title", "https://example.test/shared-url"),
    ]);
    expect(database.articles.listArticlePage(partner.id, { state: "all" }).articles).toMatchObject([
      { title: "Exact shared title", url: "https://example.test/shared-url" },
    ]);
  });

  it("does not deliver skipped duplicates when the window expires, even on an unchanged feed", async () => {
    const database = await temporaryDatabase();
    cleanups.push(() => database.close());
    const feed = database.feeds.createFeed(1, { feedUrl: "https://example.test/news" });
    const story = (externalId: string) => ({
      externalId,
      url: `https://example.test/${externalId}`,
      title: "Weekly report",
      author: null,
      publishedAt: null,
      summary: "",
      imageUrl: null,
      feedContentHtml: null,
    });
    const publish = (...ids: string[]) =>
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: { title: "News", siteUrl: null, articles: ids.map(story) },
      });
    const urls = () =>
      database.articles.listArticlePage(1, { state: "all" }).articles.map(({ url }) => url);
    publish("original", "duplicate");
    expect(urls()).toEqual(["https://example.test/original"]);
    database.connection.prepare("UPDATE feed_articles SET delivered_at = '2020-01-01'").run();
    completeFeedRefresh(database.feeds, feed.id, { httpStatus: 304, etag: null });
    expect(urls()).toEqual(["https://example.test/original"]);
    publish("duplicate", "next-issue");
    expect(urls()).toEqual(["https://example.test/next-issue", "https://example.test/original"]);
  });

  it("preserves an extracted thumbnail when feed metadata changes", async () => {
    const database = await temporaryDatabase();
    cleanups.push(() => database.close());
    const feed = database.feeds.createFeed(TEST_USER_ID, {
      feedUrl: "https://example.test/feed",
      title: "Feed",
    });
    const parsedArticle = {
      externalId: "story",
      title: "Original title",
      url: "https://example.test/story",
      author: null,
      publishedAt: null,
      summary: "Summary",
      imageUrl: null,
      feedContentHtml: "<p>Feed summary without an image.</p>",
    };
    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: { title: "Feed", siteUrl: "https://example.test", articles: [parsedArticle] },
    });
    const articleId = database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles[0]
      ?.id;
    if (!articleId) throw new Error("Article was not stored");
    expect(database.extractions.requestExtraction(TEST_USER_ID, articleId)).toBe(true);
    const job = database.extractions.claimExtraction(articleId);
    if (!job) throw new Error("Missing extraction request");
    database.extractions.completeExtraction(job, {
      contentHtml: '<p>Full article.</p><img src="https://cdn.example.test/hero.jpg">',
      imageUrl: "https://cdn.example.test/hero.jpg",
      contentSource: "article",
      status: "complete",
      error: null,
    });

    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Feed",
        siteUrl: "https://example.test",
        articles: [{ ...parsedArticle, title: "Updated title" }],
      },
    });

    expect(database.articles.getArticle(TEST_USER_ID, articleId)).toMatchObject({
      title: "Updated title",
      imageUrl: "https://cdn.example.test/hero.jpg",
      extractionStatus: "complete",
    });
  });

  it.each([false, true])(
    "rejects an obsolete extraction after a publisher edit (replacement in progress: %s)",
    async (restart) => {
      const database = await temporaryDatabase();
      cleanups.push(() => database.close());
      const feed = database.feeds.createFeed(TEST_USER_ID, {
        feedUrl: "https://example.test/feed",
        title: "Feed",
      });
      const article = {
        externalId: "story",
        title: "Story",
        url: "https://example.test/old-story",
        author: null,
        publishedAt: null,
        summary: "Old summary",
        imageUrl: null,
        feedContentHtml: "<p>Old feed article.</p>",
      };
      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: { title: "Feed", siteUrl: "https://example.test", articles: [article] },
      });
      const articleId = database.articles.listArticlePage(TEST_USER_ID, { state: "all" })
        .articles[0]?.id;
      if (!articleId) throw new Error("Article was not stored");
      expect(database.extractions.requestExtraction(TEST_USER_ID, articleId)).toBe(true);
      const job = database.extractions.claimExtraction(articleId);
      if (!job) throw new Error("Missing extraction request");

      completeFeedRefresh(database.feeds, feed.id, {
        httpStatus: 200,
        etag: null,
        parsed: {
          title: "Feed",
          siteUrl: "https://example.test",
          articles: [
            {
              ...article,
              url: "https://example.test/new-story",
              summary: "New summary",
              feedContentHtml: "<p>New feed article.</p>",
            },
          ],
        },
      });
      if (restart)
        expect(database.extractions.requestExtraction(TEST_USER_ID, articleId)).toBe(true);
      const replacement = database.extractions.claimExtraction(articleId);
      expect(Boolean(replacement)).toBe(restart);

      database.extractions.completeExtraction(job, {
        contentHtml: "<p>Obsolete extracted article.</p>",
        imageUrl: null,
        contentSource: "article",
        status: "complete",
        error: null,
      });

      expect(database.articles.getArticle(TEST_USER_ID, articleId)).toMatchObject({
        url: "https://example.test/new-story",
        summary: "New summary",
        feedContentHtml: "<p>New feed article.</p>",
        contentHtml: null,
        extractionStatus: restart ? "processing" : "feed",
      });
      if (replacement) {
        database.extractions.completeExtraction(replacement, {
          contentHtml: "<p>Corrected story.</p>",
          imageUrl: null,
          contentSource: "article",
          status: "complete",
          error: null,
        });
        expect(database.articles.getArticle(TEST_USER_ID, articleId)).toMatchObject({
          contentHtml: "<p>Corrected story.</p>",
          extractionStatus: "complete",
        });
      }
    },
  );

  it("stores playable media without text extraction and filters Shorts by media type", async () => {
    const database = await temporaryDatabase();
    cleanups.push(() => database.close());
    const feed = database.feeds.createFeed(TEST_USER_ID, {
      feedUrl: "https://www.youtube.com/feeds/videos.xml?channel_id=UCexample",
      title: "Video feed",
      includeShorts: true,
    });
    const video = youtubeMediaFromUrl("https://www.youtube.com/watch?v=regular123");
    const short = youtubeMediaFromUrl("https://www.youtube.com/shorts/short123");
    if (!video || !short) throw new Error("Expected YouTube media metadata");

    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Video feed",
        siteUrl: "https://www.youtube.com/channel/UCexample",
        articles: [
          {
            externalId: "regular123",
            title: "Regular upload",
            url: "https://www.youtube.com/watch?v=regular123",
            author: "Example channel",
            publishedAt: "2026-07-16T13:00:20.000Z",
            summary: "Regular description",
            imageUrl: video.thumbnailUrl,
            media: video,
            feedContentHtml: null,
          },
          {
            externalId: "short123",
            title: "Short upload",
            url: "https://www.youtube.com/shorts/short123",
            author: "Example channel",
            publishedAt: "2026-07-15T14:09:22.000Z",
            summary: "",
            imageUrl: short.thumbnailUrl,
            media: short,
            feedContentHtml: null,
          },
        ],
      },
    });

    expect(
      database.articles.listArticlePage(TEST_USER_ID, { state: "all" }).articles,
    ).toMatchObject([
      { title: "Regular upload", extractionStatus: "feed", media: { type: "video" } },
      { title: "Short upload", extractionStatus: "feed", media: { type: "short" } },
    ]);

    const rule = database.rules.createRule(TEST_USER_ID, {
      name: "Hide Shorts",
      conditions: [{ field: "media", pattern: "short" }],
      conditionOperator: "and",
      action: "hide",
    });
    expect(rule.matchedCount).toBe(1);
    expect(
      database.articles
        .listArticlePage(TEST_USER_ID, { state: "all" })
        .articles.map((article) => article.title),
    ).toEqual(["Regular upload"]);
  });

  it("prioritizes an opened article and charges only once while its download is queued", async () => {
    let releaseFirst: (() => void) | undefined;
    let reportFirstStarted: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => {
      reportFirstStarted = resolve;
    });
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const requestOrder: string[] = [];
    const articleBody = `<article><h1>Readable</h1><p>${"Article text. ".repeat(80)}</p></article>`;
    const server = createServer((request, response) => {
      const path = request.url ?? "";
      requestOrder.push(path);
      if (path === "/first") {
        reportFirstStarted?.();
        void firstReleased.then(() => {
          response.writeHead(200, { "Content-Type": "text/html" });
          response.end(articleBody);
        });
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(articleBody);
    });
    const baseUrl = await listen(server);
    const database = new AppDatabase(":memory:", 30, serverPolicy({ articleExtractionsPerDay: 3 }));
    const extraction = new ExtractionQueue(database.extractions, 1, 2_000, fetch);
    const refresh = new FeedRefreshService(
      database.feeds,
      new DefaultFeedSourceLoader(
        (task) => database.feeds.runOutbound(task),
        2_000,
        undefined,
        fetch,
      ),
      1,
    );
    const authService = new AuthService(database.auth);
    expect(await authService.register(TEST_ACCOUNT.username, TEST_ACCOUNT.password)).not.toBeNull();
    const app = await createApp({
      ...createApplicationServices({
        credentialCipher: null,
        database,
        extractionQueue: extraction,
        refreshService: refresh,
      }),
      authService,
    });
    cleanups.push(async () => {
      releaseFirst?.();
      await app.close();
      await Promise.all([refresh.stop(), extraction.stop()]);
      database.close();
    });

    const feed = database.feeds.createFeed(TEST_USER_ID, {
      feedUrl: `${baseUrl}/feed`,
      title: "Priority",
    });
    completeFeedRefresh(database.feeds, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Priority",
        siteUrl: baseUrl,
        articles: ["first", "second", "opened"].map((name) => ({
          externalId: name,
          title: name,
          url: `${baseUrl}/${name}`,
          author: null,
          publishedAt: null,
          summary: "",
          imageUrl: null,
          feedContentHtml: null,
        })),
      },
    });
    const articleIds = new Map(
      database.articles
        .listArticlePage(TEST_USER_ID, { state: "all" })
        .articles.map((article) => [article.title, article.id]),
    );
    const firstId = articleIds.get("first");
    const secondId = articleIds.get("second");
    const openedId = articleIds.get("opened");
    if (!firstId || !secondId || !openedId) throw new Error("Expected queued articles");

    expect(database.extractions.requestExtraction(TEST_USER_ID, firstId)).toBe(true);
    extraction.prioritize(firstId);
    await firstStarted;

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: TEST_ACCOUNT,
    });
    const setCookie = login.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";", 1)[0];
    for (const id of [openedId, secondId, openedId]) {
      const response = await app.inject({
        method: "POST",
        url: `/api/articles/${id}/extract`,
        headers: { cookie: cookie ?? "" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id, extractionStatus: "pending" });
    }
    releaseFirst?.();
    await extraction.waitForIdle();

    expect(requestOrder).toEqual(["/first", "/opened", "/second"]);
  });

  it("rejects private full-article targets before sending a request", async () => {
    let hits = 0;
    const server = createServer((_request, response) => {
      hits += 1;
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<!doctype html><article><h1>Private article</h1></article>");
    });
    const baseUrl = await listen(server);

    const outcome = await extractArticle({ id: 1, url: baseUrl });

    expect(outcome).toMatchObject({
      status: "failed",
      error: "This page is not public. Use a page that is available on the public internet.",
    });
    expect(hits).toBe(0);
  });
});
