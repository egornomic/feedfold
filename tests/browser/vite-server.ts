import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";

export type BrowserServer = Awaited<ReturnType<typeof startBrowserServer>>;

export async function startBrowserServer(
  apiOrigin: string,
  { extraRoutes = [] }: { extraRoutes?: string[] } = {},
) {
  const proxy = Object.fromEntries(
    ["/api", ...extraRoutes].map((path) => [path, { target: apiOrigin }]),
  );
  // Vite starts at 5173 even for port 0. Give each worker its own first choice.
  const port = 5173 + Number(process.env.VITEST_POOL_ID);
  const cacheDir = await mkdtemp(join(tmpdir(), "feedfold-vite-"));
  const vite = await createServer({
    configFile: false,
    plugins: [react()],
    cacheDir,
    // Keep HTML test reports out of each worker's dependency scan.
    optimizeDeps: { entries: ["index.html"] },
    server: { host: "127.0.0.1", port, proxy },
  });
  await vite.listen();
  return {
    origin: vite.resolvedUrls?.local[0] ?? "",
    async close() {
      // Registration can finish before the first page loads. Let the initial
      // scan and its bundle writes finish before removing the cache.
      const optimizer = vite.environments.client?.depsOptimizer;
      if (optimizer) {
        await optimizer.scanProcessing;
        await Promise.all(
          Object.values(optimizer.metadata.discovered).map((dep) => dep.processing),
        );
      }
      await vite.close();
      await rm(cacheDir, { recursive: true, force: true });
    },
  };
}
