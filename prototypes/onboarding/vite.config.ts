import { QueryClient } from "@tanstack/react-query";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { discoverFeed } from "../../src/server/feed-discovery";

import { suggestions } from "./feeds";

const samples = new QueryClient();

async function loadPreview(url: string) {
    const result = await discoverFeed(url);
    if (result.kind !== "published") {
        throw new Error("No published feed found. Try a direct feed URL.");
    }
    return result.preview;
}

// Keep the same examples available across trials. Never cache user URLs on the server.
function getPreview(url: string) {
    if (!suggestions.some((feed) => feed.url === url)) {
        return loadPreview(url);
    }
    return samples.ensureQueryData({
        queryKey: ["suggestion", url],
        queryFn: () => loadPreview(url),
        staleTime: 10 * 60_000,
        revalidateIfStale: true,
        retry: 1,
    });
}

// Run from the project root with vite --config prototypes/onboarding/vite.config.ts
export default defineConfig({
    server: { host: "127.0.0.1", port: 45180, strictPort: true },
    optimizeDeps: { entries: ["prototypes/onboarding/index.html"] },
    plugins: [
        react(),
        {
            name: "onboarding-preview",
            configureServer(server) {
                // Use the reader's public feed discovery without a database or account.
                server.middlewares.use("/preview", async (req, res) => {
                    res.setHeader("Content-Type", "application/json");
                    const address = new URL(
                        req.url ?? "/",
                        "http://localhost",
                    ).searchParams.get("url");
                    if (!address || !URL.canParse(address)) {
                        res.end(
                            JSON.stringify({
                                error: "Enter a website or feed address.",
                            }),
                        );
                        return;
                    }
                    try {
                        res.end(JSON.stringify(await getPreview(address)));
                    } catch (error) {
                        res.end(
                            JSON.stringify({ error: (error as Error).message }),
                        );
                    }
                });
            },
        },
    ],
});
