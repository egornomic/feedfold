import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import type { FastifyInstance } from "fastify";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll } from "vitest";

// Use each reader's own origin for its API, media and page. Vite shares
// transformed modules across tests without sharing cookies or server state.
const resources = new AsyncDisposableStack();
let vite: ViteDevServer;

beforeAll(async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "feedfold-vite-"));
  resources.defer(() => rm(cacheDir, { recursive: true, force: true }));
  // Vite's client connects even with HMR off. Let the OS choose a free
  // loopback port for this suite instead of sharing Vite's default port.
  const socket = resources.use(createHttpServer());
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address() as AddressInfo;
  vite = await createServer({
    configFile: false,
    plugins: [react()],
    cacheDir,
    // Keep HTML test reports out of each worker's dependency scan.
    optimizeDeps: { entries: ["index.html"] },
    server: {
      host: "127.0.0.1",
      middlewareMode: true,
      ws: { server: socket, host: "127.0.0.1", clientPort: port },
    },
  });
  resources.defer(() => vite.close());
  resources.defer(async () => {
    // Registration can finish before the first page loads. Let the initial
    // scan and its bundle writes finish before removing the cache.
    const optimizer = vite.environments.client?.depsOptimizer;
    if (optimizer) {
      await optimizer.scanProcessing;
      await Promise.all(Object.values(optimizer.metadata.discovered).map((dep) => dep.processing));
    }
  });
}, 30_000);
afterAll(() => resources.disposeAsync(), 30_000);

export function serveBrowser(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) => {
    reply.hijack();
    vite.middlewares(request.raw, reply.raw);
  });
}
