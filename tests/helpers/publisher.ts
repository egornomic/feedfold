import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { onTestFinished } from "vitest";

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export function serve(handler: RequestListener): Promise<string> {
  return listen(createServer(handler));
}

// Keep the publisher's path, query and request headers when serving a fixed host locally.
export function fetchFrom(origin: string) {
  return (address: string, options: RequestInit) => {
    const { pathname, search } = new URL(address);
    return fetch(origin + pathname + search, options);
  };
}
