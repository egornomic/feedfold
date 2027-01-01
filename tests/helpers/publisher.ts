import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import type { WebFeedConfig } from "../../src/shared/api/web-feeds.js";
import { afterTest } from "./resources.js";

export async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  afterTest(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// Keep the publisher's path, query and request headers when serving a fixed host locally.
export function fetchFrom(origin: string) {
  return (address: string, options: RequestInit) => {
    const { pathname, search } = new URL(address);
    return fetch(origin + pathname + search, options);
  };
}

export function savedArticleConfig(pageUrl: string): WebFeedConfig {
  return {
    pageUrl,
    selectors: {
      item: "main > article",
      link: "a[href]",
      title: "a[href]",
      date: null,
      author: null,
      summary: null,
      image: null,
    },
  };
}
