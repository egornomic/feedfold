import { JSDOM } from "jsdom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { VirtuosoMockContext } from "react-virtuoso";
import { vi } from "vitest";
import { ApplicationApi } from "../../src/server/application-api.js";
import { AppDatabase } from "../../src/server/database.js";
import { ApplicationApiError } from "../../src/server/errors.js";
import { FeedRefreshService } from "../../src/server/features/refresh/service.js";
import type { fetchFeed } from "../../src/server/feed-http.js";
import { DefaultFeedSourceLoader } from "../../src/server/feed-source-loader.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import type { ApiOperation, ApiOutput, ApiRequest } from "../../src/shared/api/operations.js";
import type { DesktopResponse, FeedfoldDesktopBridge } from "../../src/shared/desktop.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { createReaderFeed } from "../helpers/reader-backlog.js";
import { exposeBrowserGlobals, waitFor } from "./react-harness.js";

export function readerFixture(
  path = "/articles/unread",
  count = 10,
  fetchSource: typeof fetchFeed = async () => new Response(null, { status: 304 }),
) {
  const database = new AppDatabase(":memory:");
  for (const feed of database.feeds.listFeeds(1)) database.feeds.deleteFeed(1, feed.id);
  const feed = createReaderFeed(database, "Reading queue", "https://example.test/reading.xml");
  completeFeedRefresh(database.feeds, feed.id, {
    httpStatus: 200,
    etag: null,
    parsed: {
      title: feed.title,
      siteUrl: null,
      articles: Array.from({ length: count }, (_, index) => ({
        externalId: `article-${index}`,
        title: `Article ${index + 1}`,
        url: null,
        author: null,
        publishedAt: new Date(Date.UTC(2026, 8, 22, 12, 0, -index)).toISOString(),
        summary: `Summary ${index + 1}`,
        imageUrl: null,
        feedContentHtml: `<p>Full content ${index + 1}</p>`,
      })),
    },
  });
  const loader = new DefaultFeedSourceLoader(
    (task) => database.feeds.runOutbound(task),
    1_000,
    undefined,
    fetchSource,
  );
  const services = createApplicationServices({
    database,
    credentialCipher: null,
    refreshService: new FeedRefreshService(database.feeds, loader, 1),
  });
  const application = new ApplicationApi(services);
  const gates = new Map<
    ApiOperation,
    { wait: () => Promise<void>; release: () => void; beforeRequest: boolean }
  >();
  const bridge: FeedfoldDesktopBridge = {
    platform: "desktop",
    invoke: async <K extends ApiOperation>(
      request: ApiRequest<K>,
    ): Promise<DesktopResponse<ApiOutput<K>>> => {
      try {
        const gate = gates.get(request.operation);
        if (gate?.beforeRequest) {
          await gate.wait();
        }
        const value = await application.invoke(request);
        if (gate && !gate.beforeRequest) {
          await gate.wait();
        }
        return { ok: true, value };
      } catch (error) {
        return {
          ok: false,
          error: {
            message: error instanceof Error ? error.message : String(error),
            status: error instanceof ApplicationApiError ? error.status : 500,
            code: error instanceof ApplicationApiError ? error.code : null,
          },
        };
      }
    },
    exportOpml: async () => ({ ok: true, value: undefined }),
    onDataChanged: (listener) => services.refreshService.subscribe(1, listener),
  };
  const dom = new JSDOM('<div id="app"></div>', {
    pretendToBeVisual: true,
    url: `https://feedfold.test${path}`,
  });
  Object.defineProperty(dom.window, "feedfoldDesktop", { value: bridge });
  const compactViewport = Object.assign(new dom.window.EventTarget(), { matches: false });
  Object.defineProperty(dom.window, "matchMedia", {
    value: (query: string) =>
      query === "(max-width: 1020px)"
        ? compactViewport
        : Object.assign(new dom.window.EventTarget(), {
            matches: query === "(prefers-reduced-motion: reduce)",
          }),
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, "scrollIntoView", { value: () => {} });
  dom.window.document.documentElement.dataset.inputModality = "keyboard";
  const restore = exposeBrowserGlobals(dom.window);
  const container = dom.window.document.querySelector<HTMLElement>("#app");
  if (!container) throw new Error("The reader fixture is incomplete");
  const root = createRoot(container);

  return {
    setCompactViewport: async (matches: boolean) => {
      await act(async () => {
        compactViewport.matches = matches;
        compactViewport.dispatchEvent(new dom.window.Event("change"));
      });
    },
    database,
    services,
    feed,
    application,
    container,
    dom,
    hold(operation: ApiOperation, beforeRequest = false) {
      let waiting = false;
      const reply = Promise.withResolvers<void>();
      const gate = {
        beforeRequest,
        waitForRequest: () => waitFor(`pending ${operation} request`, () => waiting),
        wait() {
          waiting = true;
          return reply.promise;
        },
        release() {
          gates.delete(operation);
          reply.resolve();
        },
        fail(status = 503) {
          gates.delete(operation);
          reply.reject(new ApplicationApiError(status, "Request failed"));
        },
      };
      gates.set(operation, gate);
      return gate;
    },
    async mount(element?: ReactElement) {
      const modulePath: string = "../../src/client/app/app.js";
      const content = element ?? createElement((await import(modulePath)).App);
      await act(async () =>
        root.render(
          createElement(
            VirtuosoMockContext.Provider,
            { value: { viewportHeight: 40000, itemHeight: 146 } },
            createElement(StrictMode, null, content),
          ),
        ),
      );
    },
    async close() {
      await act(async () => {
        for (const gate of gates.values()) gate.release();
        root.unmount();
        await vi.dynamicImportSettled();
      });
      await Promise.all([services.refreshService.stop(), services.extractionQueue.stop()]);
      await services.webFeedService.close();
      database.close();
      dom.window.close();
      restore();
    },
  };
}
