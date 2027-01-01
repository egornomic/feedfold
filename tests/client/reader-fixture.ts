import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Sqlite from "better-sqlite3";
import { JSDOM } from "jsdom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { VirtuosoMockContext } from "react-virtuoso";
import { expect, vi } from "vitest";
import { DesktopApi } from "../../src/desktop/api.js";
import { AppDatabase } from "../../src/server/database.js";
import type { fetchPublic } from "../../src/server/network/public.js";
import { createApplicationServices } from "../../src/server/runtime/application-runtime.js";
import type { ApiOperation, ApiOutput, ApiRequest } from "../../src/shared/api/operations.js";
import type { DesktopResponse, FeedfoldDesktopBridge } from "../../src/shared/desktop.js";
import { desktopBridge, desktopReader } from "../helpers/desktop.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { createReaderFeed } from "../helpers/reader-backlog.js";
import { exposeBrowserGlobals, waitFor } from "./react-harness.js";

export function readerFixture(
  path = "/articles/unread",
  count = 10,
  fetchSource?: typeof fetchPublic,
) {
  // Each window starts a new application with its own desktop bridge.
  vi.resetModules();
  const directory = mkdtempDisposableSync(join(tmpdir(), "feedfold-reader-"));
  const file = join(directory.path, "library.db");
  const database = new AppDatabase(file);
  for (const feed of database.feeds.listFeeds(1)) database.feeds.deleteFeed(1, feed.id);
  const feed = createReaderFeed(database, "Reading queue", "https://example.test/reading.xml");
  completeFeedRefresh(database, feed.id, {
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
  const services = createApplicationServices({
    database,
    credentialCipher: null,
    ...(fetchSource && { feedFetcher: fetchSource }),
  });
  const application = new DesktopApi(services);
  const gates = new Map<
    ApiOperation,
    {
      wait: () => Promise<void>;
      release: () => void;
      beforeRequest: boolean;
      completed: (response: DesktopResponse) => void;
    }
  >();
  const bridge: FeedfoldDesktopBridge = {
    ...desktopBridge(application),
    invoke: async <K extends ApiOperation>(
      request: ApiRequest<K>,
    ): Promise<DesktopResponse<ApiOutput<K>>> => {
      const gate = gates.get(request.operation);
      if (gate?.beforeRequest) {
        await gate.wait();
      }
      const response = await application.invoke<K>(request);
      if (gate && !gate.beforeRequest) {
        await gate.wait();
      }
      gate?.completed(response);
      return response;
    },
  };
  const dom = new JSDOM('<div id="app"></div>', {
    pretendToBeVisual: true,
    url: `https://feedfold.test${path}`,
  });
  Object.defineProperty(dom.window, "feedfoldDesktop", { value: bridge });
  Object.defineProperty(dom.window, "matchMedia", {
    value: (query: string) =>
      Object.assign(new dom.window.EventTarget(), {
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
    database,
    services,
    feed,
    reader: desktopReader(application),
    container,
    dom,
    async whileLocked(run: () => Promise<void>) {
      // An exclusive maintenance transaction must block reads as well as writes.
      const { connection } = database;
      const timeout = connection.pragma("busy_timeout", { simple: true });
      connection.pragma("journal_mode = DELETE");
      connection.pragma("busy_timeout = 0");
      const writer = new Sqlite(file);
      try {
        writer.exec("BEGIN EXCLUSIVE");
        await run();
      } finally {
        writer.close();
        connection.pragma("journal_mode = WAL");
        connection.pragma(`busy_timeout = ${timeout}`);
      }
    },
    hold(operation: ApiOperation, beforeRequest = false) {
      let waiting = false;
      const reply = Promise.withResolvers<void>();
      const response = Promise.withResolvers<DesktopResponse>();
      const gate = {
        beforeRequest,
        completed: response.resolve,
        async expectBusy() {
          gate.release();
          await expect(response.promise).resolves.toMatchObject({
            ok: false,
            error: { status: 503 },
          });
        },
        waitForRequest: () => waitFor(`pending ${operation} request`, () => waiting),
        wait() {
          waiting = true;
          return reply.promise;
        },
        release() {
          gates.delete(operation);
          reply.resolve();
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
      await act(async () => vi.dynamicImportSettled());
    },
    async close() {
      await act(async () => {
        for (const gate of gates.values()) gate.release();
        root.unmount();
        await vi.dynamicImportSettled();
      });
      await services.stop();
      database.close();
      directory.remove();
      dom.window.close();
      restore();
    },
  };
}
