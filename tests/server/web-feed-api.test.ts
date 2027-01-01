import type { FastifyInstance, InjectOptions } from "fastify";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import type { WebFeedPage } from "../../src/shared/api/web-feeds.js";
import type {
  Article,
  ArticlePage,
  BootstrapData,
  Feed,
  RefreshResult,
} from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { serve } from "../helpers/publisher.js";
import { readerEvents } from "../helpers/reader-events.js";
import { afterTest } from "../helpers/resources.js";
import { createTestAuth, registerReader } from "../helpers/session.js";
import { openTestDatabase } from "../helpers/storage.js";

type FixtureMode = "initial" | "updated" | "http_error" | "changed";

async function library(app: FastifyInstance, cookie: string) {
  const response = await app.inject({ url: "/api/bootstrap", headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return response.json<BootstrapData>();
}

function updateCard(
  slug: string,
  title: string,
  author: string,
  summary: string,
  date: string,
): string {
  return `<article class="update-card">
    <h2><a href="/updates/${slug}">${title}</a></h2>
    <time datetime="${date}">${date}</time>
    <span class="byline">${author}</span>
    <p class="summary">${summary}</p>
    <img src="/images/${slug}.jpg" alt="">
  </article>`;
}

function fixtureItems(mode: Exclude<FixtureMode, "http_error">): string {
  if (mode === "changed") {
    return `<section aria-label="Replacement updates">
      <article class="replacement-card">
        <h2><a href="/updates/epsilon">Epsilon release</a></h2>
        <p>Replacement layout one.</p>
      </article>
      <article class="replacement-card">
        <h2><a href="/updates/zeta">Zeta release</a></h2>
        <p>Replacement layout two.</p>
      </article>
      <article class="replacement-card">
        <h2><a href="/updates/eta">Eta release</a></h2>
        <p>Replacement layout three.</p>
      </article>
    </section>`;
  }
  if (mode === "updated") {
    return `<section aria-label="Latest updates">
      ${updateCard("gamma", "Gamma release", "Lin", "Gamma remains available.", "2026-07-22T12:00:00Z")}
      ${updateCard("alpha", "Alpha release revised", "Ada", "Alpha metadata was updated.", "2026-07-20T10:00:00Z")}
      ${updateCard("delta", "Delta release", "Margaret", "Delta is newly available.", new Date().toISOString())}
      <article class="update-card duplicate">
        <h2><a href="/updates/alpha#details">Alpha release details</a></h2>
        <p class="summary">The same release is linked twice.</p>
      </article>
    </section>`;
  }
  return `<section aria-label="Latest updates">
    ${updateCard("alpha", "Alpha release", "Ada", "Alpha is available.", "2026-07-20T10:00:00Z")}
    ${updateCard("beta", "Beta release", "Grace", "Beta is available.", "2026-07-21T11:00:00Z")}
    ${updateCard("gamma", "Gamma release", "Lin", "Gamma is available.", "2026-07-22T12:00:00Z")}
  </section>`;
}

describe("authenticated web-feed API", () => {
  it("subscribes to a suggested list with a long publisher-generated identifier", async () => {
    const pageUrl = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<!doctype html><title>Arts centre</title>
        <section id="${"calendar-".repeat(240)}" class="events">
          <article><a href="/jazz">Jazz night</a></article>
          <article><a href="/ballet">Ballet</a></article>
        </section>`);
    });
    const database = openTestDatabase(":memory:");
    const { app, close } = await createTestApp(database, createTestAuth(database), {
      webFeed: { allowPrivateNetworks: true, settleQuietMs: 50, settleTimeoutMs: 500 },
    });
    afterTest(close);
    const headers = { cookie: await registerReader(app) };
    const analysis = await app.inject({
      method: "POST",
      url: "/api/web-feeds/analyze",
      headers,
      payload: { url: pageUrl },
    });
    expect(analysis.statusCode).toBe(200);
    const [events] = analysis.json<WebFeedPage>().candidates;
    expect(events?.itemCount).toBe(2);

    const saved = await app.inject({
      method: "POST",
      url: "/api/feeds",
      headers,
      payload: { sourceKind: "web", feedUrl: pageUrl, webConfig: events?.config },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json<Feed>().totalCount).toBe(2);
  });

  it("reports unusable Chromium as a service failure and accepts the same selection after recovery", async () => {
    const pageUrl = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<!doctype html><title>News</title>${fixtureItems("initial")}`);
    });
    const database = openTestDatabase(":memory:");
    // Point at a real, non-executable file until the browser installation is repaired.
    let executablePath: string | undefined = import.meta.filename;
    const { app, close } = await createTestApp(database, createTestAuth(database), {
      webFeed: {
        allowPrivateNetworks: true,
        settleQuietMs: 100,
        browserFactory: () => chromium.launch(executablePath ? { executablePath } : {}),
      },
    });
    afterTest(close);
    const cookie = await registerReader(app);
    const subscribe = () =>
      app.inject({
        method: "POST",
        url: "/api/feeds",
        headers: { cookie },
        payload: {
          sourceKind: "web",
          feedUrl: pageUrl,
          webConfig: {
            pageUrl,
            selectors: {
              item: "article",
              title: "h2",
              link: "a",
              summary: "p",
              date: "time",
              author: ".byline",
              image: "img",
            },
          },
        },
      });

    const failed = await subscribe();
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({
      error: "Web feed loading is unavailable. Check the server's Chromium setup.",
    });
    expect((await library(app, cookie)).feeds).toEqual([]);

    executablePath = undefined;
    expect((await subscribe()).statusCode).toBe(200);
    expect((await library(app, cookie)).feeds).toMatchObject([{ totalCount: 3 }]);
  });

  it("reports publisher status and delivers stories once when creating or repairing a JavaScript feed", async () => {
    let mode: FixtureMode = "initial";
    const pageUrl = await serve((request, response) => {
      if (mode === "changed" && request.url === "/") {
        response.writeHead(302, { Location: "/changelog" }).end();
        return;
      }
      if (mode === "http_error") {
        response.writeHead(503, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        response.end("<!doctype html><title>Temporarily unavailable</title>");
        return;
      }
      if (request.url?.startsWith("/images/")) {
        response.writeHead(204, { "Cache-Control": "no-store" }).end();
        return;
      }
      response.writeHead(mode === "updated" ? 200 : 203, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(`<!doctype html>
    <html>
      <head><title>JavaScript updates</title></head>
      <body>
        <main><h1>Updates</h1><div id="app"></div></main>
        <script>
          setTimeout(() => {
            document.querySelector("#app").innerHTML = ${JSON.stringify(fixtureItems(mode))};
          }, 80);
        </script>
      </body>
    </html>`);
    });

    const database = openTestDatabase(":memory:");
    const authService = createTestAuth(database, { maxAccounts: 100 });
    const {
      app,
      close,
      refresh: refreshService,
    } = await createTestApp(database, authService, {
      webFeed: { allowPrivateNetworks: true, settleQuietMs: 150, settleTimeoutMs: 3_000 },
    });
    afterTest(close);

    const readerCookie = await registerReader(app);
    const otherCookie = await registerReader(app, "other-reader");
    const request = (cookie: string, options: InjectOptions) =>
      app.inject({ ...options, headers: { ...options.headers, cookie } });

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/web-feeds/analyze",
          payload: { url: pageUrl },
        })
      ).statusCode,
    ).toBe(401);

    const analysisResponse = await request(readerCookie, {
      method: "POST",
      url: "/api/web-feeds/analyze",
      payload: { url: pageUrl },
    });
    expect(analysisResponse.statusCode, analysisResponse.body).toBe(200);
    const analysis = analysisResponse.json<WebFeedPage>();
    expect(analysis).toMatchObject({
      pageUrl: `${pageUrl}/`,
      title: "JavaScript updates",
      savedSelectionMatched: false,
    });
    const candidate = analysis.candidates.find(({ label }) => label === "Latest updates");
    if (!candidate) throw new Error("Expected the JavaScript-rendered update suggestion");
    expect(candidate.articles.map(({ title }) => title)).toEqual([
      "Alpha release",
      "Beta release",
      "Gamma release",
    ]);

    const applicationUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const browser = await chromium.launch();
    afterTest(() => browser.close());
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: "feedfold_session",
        value: readerCookie.slice("feedfold_session=".length),
        url: applicationUrl,
      },
    ]);
    const page = await context.newPage();
    await page.goto(`${applicationUrl}/health`);
    await page.evaluate(({ snapshotId, messageToken }) => {
      window.addEventListener("message", ({ data }) => {
        if (data?.type === "feedfold:web-feed-select" && data.messageToken === messageToken) {
          document.body.dataset.selectedGroup = data.candidateId;
        }
      });
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.src = `/api/web-feed-snapshots/${snapshotId}`;
      document.body.append(frame);
    }, analysis);
    await page
      .frameLocator("iframe")
      .locator(`[data-feedfold-candidates~="${candidate.id}"]`)
      .first()
      .click();
    await page.waitForFunction(() => Boolean(document.body.dataset.selectedGroup));
    expect(await page.evaluate(() => document.body.dataset.selectedGroup)).toBe(candidate.id);
    await browser.close();

    const otherSnapshot = await request(otherCookie, {
      method: "GET",
      url: `/api/web-feed-snapshots/${analysis.snapshotId}`,
    });
    expect(otherSnapshot.statusCode).toBe(404);
    expect(otherSnapshot.json()).toMatchObject({ code: "inaccessible" });

    const watchDelivery = async () => {
      const response = await fetch(`${applicationUrl}/api/refresh/events`, {
        headers: { cookie: readerCookie },
      });
      const updates = readerEvents(response);
      expect(await updates.next()).toContain("event: connected");
      return updates;
    };

    const creation = await watchDelivery();
    const createResponse = await request(readerCookie, {
      method: "POST",
      url: "/api/feeds",
      payload: {
        sourceKind: "web",
        title: "Tracked updates",
        feedUrl: analysis.pageUrl,
        folderId: null,
        webConfig: candidate.config,
      },
    });
    expect(createResponse.statusCode).toBe(200);
    const created = createResponse.json<Feed>();
    expect(created).toMatchObject({
      lastHttpStatus: 203,
      title: "Tracked updates",
      sourceKind: "web",
      lastErrorKind: null,
      lastMatchCount: 3,
      totalCount: 3,
    });
    expect(await creation.next()).toBe("data: changed");
    expect((await library(app, readerCookie)).counts.unread).toBe(3);

    const invalidEdit = await request(readerCookie, {
      method: "PATCH",
      url: `/api/feeds/${created.id}`,
      payload: { feedUrl: `${pageUrl}/other`, title: "Wrong page" },
    });
    expect(invalidEdit.statusCode).toBe(400);
    expect(invalidEdit.json()).toEqual({
      error: "To change a web feed URL, edit its page selection.",
    });
    expect((await library(app, readerCookie)).feeds[0]).toEqual(created);

    const listArticles = async (): Promise<Article[]> => {
      const response = await request(readerCookie, {
        method: "GET",
        url: `/api/articles?state=all&feedId=${created.id}&limit=100`,
      });
      expect(response.statusCode).toBe(200);
      return response.json<ArticlePage>().articles;
    };
    const initialArticles = await listArticles();
    expect(initialArticles.map(({ title }) => title).sort()).toEqual([
      "Alpha release",
      "Beta release",
      "Gamma release",
    ]);
    const initialAlpha = initialArticles.find(({ url }) => url === `${pageUrl}/updates/alpha`);
    if (!initialAlpha) throw new Error("Expected the initial Alpha article");
    const stateResponse = await request(readerCookie, {
      method: "PATCH",
      url: `/api/articles/${initialAlpha.id}/state`,
      payload: { isRead: true, isSaved: true },
    });
    expect(stateResponse.statusCode).toBe(200);
    // Duplicate deliveries and the rejected edit must not cause another library update.
    expect(await creation.next()).toContain("event: article");
    await creation.close();

    const refresh = async (): Promise<void> => {
      const response = await request(readerCookie, {
        method: "POST",
        url: `/api/feeds/${created.id}/refresh`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<RefreshResult>()).toMatchObject({ requested: 1 });
      await refreshService.waitForIdle();
    };

    mode = "updated";
    await refresh();
    const refreshedArticles = await listArticles();
    expect(refreshedArticles.map(({ url }) => url).sort()).toEqual([
      `${pageUrl}/updates/alpha`,
      `${pageUrl}/updates/beta`,
      `${pageUrl}/updates/delta`,
      `${pageUrl}/updates/gamma`,
    ]);
    expect(refreshedArticles.find(({ url }) => url === `${pageUrl}/updates/alpha`)).toMatchObject({
      id: initialAlpha.id,
      title: "Alpha release revised",
      summary: "Alpha metadata was updated.",
      isRead: true,
      isSaved: true,
    });
    expect((await library(app, readerCookie)).feeds[0]).toMatchObject({
      lastErrorKind: null,
      lastHttpStatus: 200,
      lastMatchCount: 3,
      totalCount: 4,
    });

    mode = "http_error";
    await refresh();
    expect((await library(app, readerCookie)).feeds[0]).toMatchObject({
      lastErrorKind: "http",
      lastHttpStatus: 503,
      lastMatchCount: 3,
      totalCount: 4,
    });

    mode = "changed";
    await refresh();
    expect((await library(app, readerCookie)).feeds[0]).toMatchObject({
      lastErrorKind: "selection_broken",
      lastHttpStatus: 203,
      lastMatchCount: 0,
      totalCount: 4,
    });

    const repairAnalysisResponse = await request(readerCookie, {
      method: "POST",
      url: `/api/feeds/${created.id}/web-feed/analyze`,
    });
    expect(repairAnalysisResponse.statusCode).toBe(200);
    const repairAnalysis = repairAnalysisResponse.json<
      WebFeedPage & { savedSelectionId: string }
    >();
    expect(repairAnalysis.savedSelectionMatched).toBe(false);
    const replacement = repairAnalysis.candidates.find(
      ({ label }) => label === "Replacement updates",
    );
    if (!replacement) throw new Error("Expected the replacement-layout suggestion");
    expect(replacement.config.pageUrl).toBe(`${pageUrl}/changelog`);

    const repair = await watchDelivery();
    const repairResponse = await request(readerCookie, {
      method: "PATCH",
      url: `/api/feeds/${created.id}/web-feed`,
      payload: { config: replacement.config, savedSelectionId: repairAnalysis.savedSelectionId },
    });
    expect(repairResponse.statusCode).toBe(200);
    expect(repairResponse.json<Feed>()).toMatchObject({
      lastHttpStatus: 203,
      feedUrl: `${pageUrl}/changelog`,
      lastErrorKind: null,
      lastError: null,
      lastMatchCount: 3,
      totalCount: 7,
    });
    expect(await repair.next()).toBe("data: changed");
    expect((await library(app, readerCookie)).counts.unread).toBe(6);
    const repairedArticles = await listArticles();
    expect(repairedArticles.map(({ title }) => title).sort()).toEqual([
      "Alpha release revised",
      "Beta release",
      "Delta release",
      "Epsilon release",
      "Eta release",
      "Gamma release",
      "Zeta release",
    ]);
    expect(repairedArticles.find(({ url }) => url === `${pageUrl}/updates/alpha`)).toMatchObject({
      id: initialAlpha.id,
      isRead: true,
      isSaved: true,
    });
    await close();
    expect(await repair.next()).toBeUndefined();
  }, 30_000);
});
