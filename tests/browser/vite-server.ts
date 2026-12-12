import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export async function startBrowserServer(
  directory: string,
  apiOrigin: string,
  { pwa = true, extraRoutes = [] }: { pwa?: boolean; extraRoutes?: string[] } = {},
) {
  const proxy = Object.fromEntries(
    ["/api", ...extraRoutes].map((path) => [path, { target: apiOrigin }]),
  );
  // Vite starts at 5173 even for port 0. Give each worker its own first choice.
  const port = 5173 + Number(process.env.VITEST_POOL_ID);
  const vite = await createServer({
    configFile: false,
    plugins: [react(), pwa && VitePWA()],
    cacheDir: join(directory, "vite"),
    // Keep HTML test reports out of each worker's dependency scan.
    optimizeDeps: { entries: ["index.html"] },
    server: { host: "127.0.0.1", port, proxy },
  });
  await vite.listen();
  return { vite, origin: vite.resolvedUrls?.local[0] ?? "" };
}
