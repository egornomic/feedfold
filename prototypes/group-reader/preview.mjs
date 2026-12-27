// Run from the repository root with a local { articles, feeds, folders } sample.
// The prototype uses the real reader and a per-tab, in-memory demo store.
import { copyFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const [, , sample, port = "4350"] = process.argv;
if (!sample) {
    throw new Error("Supply a local article sample as the first argument.");
}

function file(name) {
    return fileURLToPath(new URL(name, import.meta.url));
}

const outDir = await mkdtemp(join(tmpdir(), "feedfold-reader-"));
const demoApi = file("../../src/demo/api.ts");
await build({
    logLevel: "warn",
    plugins: [
        {
            name: "group-reader-sample",
            enforce: "pre",
            resolveId(source, importer) {
                if (importer === demoApi && source === "./store.js") {
                    return file("sample.ts");
                }
            },
        },
    ],
    resolve: {
        alias: [
            {
                find: /^(?:\.\/|(?:\.\.\/)+)api\/api(?:\.js)?$/,
                replacement: demoApi,
            },
            {
                find: "../features/reader/reader-workspace",
                replacement: file("workspace.tsx"),
            },
            { find: "./views/reader-pane", replacement: file("variants.tsx") },
            { find: "./article-header", replacement: file("inline.tsx") },
        ],
    },
    build: { outDir },
});
await copyFile(sample, join(outDir, "queue.json"));
const server = await preview({
    configFile: false,
    build: { outDir },
    preview: {
        host: "127.0.0.1",
        port: Number(port),
        strictPort: true,
        cors: false,
    },
});
server.printUrls();
