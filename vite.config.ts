import { createHash } from "node:crypto";
import { glob, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import {
    build,
    defineConfig,
    type Plugin,
    type PreviewServer,
    type ViteDevServer,
} from "vite";
import katexRanges from "./src/client/fonts/katex-ranges.json" with {
    type: "json",
};
import { socialUrlMetadata } from "./src/shared/social-metadata.ts";

const apiOrigin =
    process.env.FEEDFOLD_DEV_API_ORIGIN ?? "http://127.0.0.1:43001";
const devPort = Number(process.env.FEEDFOLD_DEV_PORT ?? 45173);
const codex = process.env.VITE_FEEDFOLD_CODEX === "true";
const demoMode = process.env.VITE_FEEDFOLD_DEMO === "true";
const demoDescription =
    "Try feedfold without an account. Flip through photos, watch a YouTube video and see how a rule hides a single paragraph.";
const appBasePath = demoMode ? "/demo" : "";
const appBaseUrl = `${appBasePath}/`;
const appUrl = (path: string) => `${appBasePath}${path}`;
const stripBasePath = (path: string) => path.slice(appBasePath.length) || "/";
const demoApiPath = fileURLToPath(
    new URL("./src/demo/api.ts", import.meta.url),
);
const stressApiPath = fileURLToPath(
    new URL("./src/demo/development/api.ts", import.meta.url),
);
const stressHttpPath = fileURLToPath(
    new URL("./src/demo/development/http.ts", import.meta.url),
);

function legalPages(server: ViteDevServer | PreviewServer): void {
    server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        for (const page of ["privacy", "terms"]) {
            if (url.pathname === appUrl(`/${page}/`)) {
                response.writeHead(308, {
                    Location: `${appUrl(`/${page}`)}${url.search}`,
                });
                response.end();
                return;
            }
            if (url.pathname === appUrl(`/${page}`)) {
                request.url = `${appUrl(`/legal/${page}.html`)}${url.search}`;
                break;
            }
        }
        next();
    });
}

function socialMetadataPlugin(): Plugin {
    const description = demoMode
        ? demoDescription
        : "Read articles and watch videos in one feed. Follow a single columnist from your newspaper or a whole YouTube channel without the Shorts.";
    return {
        name: "feedfold-social-metadata",
        transformIndexHtml(html) {
            return {
                html: demoMode
                    ? html.replace(
                          "</head>",
                          `${socialUrlMetadata("https://feedfold.com/demo/")}\n</head>`,
                      )
                    : html,
                tags: [
                    {
                        tag: "meta",
                        attrs: { name: "description", content: description },
                    },
                    ...Object.entries({
                        type: "website",
                        title: "feedfold",
                        description,
                    }).map(([property, content]) => ({
                        tag: "meta",
                        attrs: { property: `og:${property}`, content },
                    })),
                    ...Object.entries({
                        card: "summary_large_image",
                        title: "feedfold",
                        description,
                    }).map(([name, content]) => ({
                        tag: "meta",
                        attrs: { name: `twitter:${name}`, content },
                    })),
                ],
            };
        },
    };
}

// Keep KaTeX's own styles and alternate font formats. Only split its WOFF2 sources.
function katexFonts(): Plugin {
    return {
        name: "feedfold-katex-fonts",
        enforce: "pre",
        transform: {
            filter: { id: /\/katex\/dist\/katex\.min\.css$/ },
            handler(css) {
                return css.replace(
                    /@font-face\{[^}]*url\((fonts\/(KaTeX_[\w-]+)\.woff2)\)[^}]*\}/g,
                    (face, source: string, name: keyof typeof katexRanges) =>
                        Object.entries(katexRanges[name])
                            .map(([part, range]) =>
                                face
                                    .replaceAll("{", `{unicode-range:${range};`)
                                    .replace(
                                        source,
                                        `/src/client/fonts/${name}-${part}.woff2?no-inline`,
                                    ),
                            )
                            .join(""),
                );
            },
        },
    };
}

const coreFont = "ibm-plex-sans-latin-wght-normal-core.woff2";

// Bundle the shared font and illustration for offline use in the app.
// Static legal pages use their public URLs.
function bundleSharedAssets(): Plugin {
    const resolveAsset = (source: string) =>
        source
            .replace(`/legal/${coreFont}`, `/public/legal/${coreFont}`)
            .replace("/legal/reader-320.webp", "/public/legal/reader-320.webp");
    return {
        name: "feedfold-shared-assets",
        apply: "build",
        enforce: "pre",
        transformIndexHtml: { order: "pre", handler: resolveAsset },
        transform: {
            filter: { id: /\/(fonts\/plex\.css|landing\/reader-art\.tsx)$/ },
            handler: resolveAsset,
        },
    };
}

function readerPwa(): Plugin {
    const manifest = {
        id: appBaseUrl,
        name: "feedfold",
        short_name: "feedfold",
        description: demoMode
            ? demoDescription
            : "A quiet, keyboard-first, self-hosted feed reader.",
        start_url: appBaseUrl,
        scope: appBaseUrl,
        display: "standalone",
        categories: ["news", "productivity"],
        background_color: "#0e0f0e",
        theme_color: "#0e0f0e",
        icons: [
            {
                src: appUrl("/icons/pwa-192.png"),
                sizes: "192x192",
                type: "image/png",
                purpose: "any",
            },
            {
                src: appUrl("/icons/pwa-512.png"),
                sizes: "512x512",
                type: "image/png",
                purpose: "any maskable",
            },
        ],
        shortcuts: [
            {
                name: "Unread articles",
                short_name: "Unread",
                url: appUrl("/articles/unread"),
                icons: [
                    {
                        src: appUrl("/icons/pwa-192.png"),
                        sizes: "192x192",
                    },
                ],
            },
            {
                name: "Saved articles",
                short_name: "Saved",
                url: appUrl("/articles/saved"),
                icons: [
                    {
                        src: appUrl("/icons/pwa-192.png"),
                        sizes: "192x192",
                    },
                ],
            },
        ],
    };
    return {
        name: "feedfold-pwa",
        apply: "build",
        transformIndexHtml() {
            return [
                {
                    tag: "link",
                    attrs: {
                        rel: "manifest",
                        href: appUrl("/manifest.webmanifest"),
                    },
                },
            ];
        },
        async writeBundle({ dir }, bundle) {
            if (!dir) {
                throw new Error("Missing browser build directory.");
            }
            await writeFile(
                join(dir, "manifest.webmanifest"),
                JSON.stringify(manifest),
            );
            // Only install the initial screen. The worker caches lazy screens
            // as they are opened, including their shared scripts and styles.
            const assets = new Set<string>();
            const cover = new Set<string>();
            function include(path: string, files: Set<string>) {
                const chunk = bundle[path];
                if (files.has(path) || chunk?.type !== "chunk") {
                    return;
                }
                files.add(path);
                for (const css of chunk.viteMetadata?.importedCss ?? []) {
                    files.add(css);
                }
                for (const dependency of chunk.imports) {
                    include(dependency, files);
                }
            }
            for (const chunk of Object.values(bundle)) {
                if (chunk.type === "chunk") {
                    if (chunk.isEntry) {
                        include(chunk.fileName, assets);
                    } else if (
                        chunk.facadeModuleId?.endsWith("/landing/cover.tsx")
                    ) {
                        include(chunk.fileName, cover);
                    }
                } else if (chunk.names.includes(coreFont)) {
                    assets.add(chunk.fileName);
                }
            }
            // Only the signed-out homepage needs these hints. Keep the cover
            // out of the reader's initial download and offline installation.
            if (!demoMode) {
                const links = [];
                for (const path of cover) {
                    if (assets.has(path)) {
                        continue;
                    }
                    const rel = path.endsWith(".css")
                        ? 'rel="preload" as="style"'
                        : 'rel="modulepreload"';
                    links.push(`<link ${rel} crossorigin href="/${path}">`);
                }
                await writeFile(
                    join(dir, ".landing-preloads"),
                    links.join("\n"),
                );
            }
            const entries: { url: string; revision: string | null }[] =
                Array.from(assets, (path) => ({
                    url: appBaseUrl + path,
                    revision: null,
                }));
            for await (const path of glob(["index.html", "icons/*.png"], {
                cwd: dir,
            })) {
                const revision = createHash("sha256")
                    .update(await readFile(join(dir, path)))
                    .digest("hex");
                entries.push({ url: appBaseUrl + path, revision });
            }
            entries.sort((a, b) => a.url.localeCompare(b.url));
            await build({
                configFile: false,
                publicDir: false,
                define: {
                    __PRECACHE__: JSON.stringify(entries),
                    "process.env.NODE_ENV": JSON.stringify("production"),
                },
                build: {
                    outDir: dir,
                    emptyOutDir: false,
                    lib: {
                        entry: "src/client/worker.ts",
                        formats: ["iife"],
                        name: "FeedfoldWorker",
                        fileName: () => "sw.js",
                    },
                },
            });
        },
    };
}

export default defineConfig(({ command, mode }) => ({
    base: appBaseUrl,
    resolve: {
        alias:
            demoMode || command === "serve"
                ? [
                      {
                          find: /^(?:\.\/|(?:\.\.\/)+)api\/api(?:\.js)?$/,
                          replacement:
                              command === "serve" ? stressApiPath : demoApiPath,
                      },
                      ...(command === "serve"
                          ? [
                                {
                                    find: /^(?:(?:\.\.\/)+api\/|\.\/)http-request(?:\.js)?$/,
                                    replacement: stressHttpPath,
                                },
                            ]
                          : []),
                  ]
                : [],
    },
    plugins: [
        {
            name: "feedfold-legal-pages",
            configureServer: legalPages,
            configurePreviewServer: legalPages,
        },
        katexFonts(),
        react(),
        mode !== "desktop" && bundleSharedAssets(),
        mode !== "desktop" && readerPwa(),
        socialMetadataPlugin(),
    ],
    root: ".",
    optimizeDeps: { entries: ["index.html"] },
    build: {
        outDir: demoMode ? "dist/demo" : "dist/client",
        emptyOutDir: true,
        // Keep the framework cached across reader changes.
        rolldownOptions: {
            output: {
                codeSplitting: {
                    groups: [
                        {
                            name: "framework",
                            test: /node_modules\/(react|react-dom|scheduler|@tanstack)\//,
                        },
                        { name: "startup", tags: ["$initial"] },
                        {
                            name: "motion",
                            test: /node_modules\/(motion|framer-motion|motion-dom|motion-utils)\//,
                        },
                        { name: "drag", test: "node_modules/@dnd-kit/" },
                        // Keep shared dependencies out of the reader bundle so
                        // the cover, login and setup can each load independently.
                        {
                            name: "icons",
                            test: "node_modules/lucide-react/",
                            minShareCount: 2,
                        },
                        {
                            name: "forms",
                            test: /src\/client\/(ui\/dialog|api\/use-request-mutation)\./,
                        },
                        {
                            name: "reader-data",
                            test: /shared\/(telegram|x)\.ts$|features\/(reader\/reader-data|feeds\/(feed-favicon|feed-source-options|folder-hierarchy|feed-format))\./,
                        },
                        {
                            name: "swipe",
                            test: "src/client/features/reader/interaction/article-swipe.ts",
                        },
                        {
                            name: "reader",
                            test: "src/client/app/app-shell.tsx",
                        },
                    ],
                },
            },
        },
    },
    server: {
        host: codex ? "127.0.0.1" : "0.0.0.0",
        fs: { allow: ["index.html", "src", "public", "node_modules"] },
        port: devPort,
        strictPort: true,
        proxy: {
            [appUrl("/api")]: {
                target: apiOrigin,
                rewrite: stripBasePath,
                configure(proxy) {
                    if (!codex) {
                        return;
                    }
                    // Cookies share a host across ports. Keep concurrent worktrees independent.
                    const prefix = `codex_${devPort}_`;
                    proxy.on("proxyReq", (request, incoming) => {
                        const cookies = incoming.headers.cookie
                            ?.split(/;\s*/)
                            .filter((cookie) => cookie.startsWith(prefix))
                            .map((cookie) => cookie.slice(prefix.length));
                        request.setHeader("cookie", cookies?.join("; ") ?? "");
                    });
                    proxy.on("proxyRes", ({ headers }) => {
                        if (headers["set-cookie"]) {
                            headers["set-cookie"] = headers["set-cookie"].map(
                                (cookie) => prefix + cookie,
                            );
                        }
                    });
                },
            },
            [appUrl("/health")]: {
                target: apiOrigin,
                rewrite: stripBasePath,
            },
        },
    },
}));
