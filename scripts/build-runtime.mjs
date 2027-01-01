import { glob, unlink } from "node:fs/promises";
import { build } from "esbuild";

const runtime = {
    bundle: true,
    platform: "node",
    target: "node24",
    packages: "external",
    format: "esm",
    sourcemap: true,
    logLevel: "info",
};

if (process.argv[2] === "server") {
    const { metafile } = await build({
        ...runtime,
        entryPoints: ["src/server/index.ts", "src/server/manage-accounts.ts"],
        outdir: "dist/server",
        splitting: true,
        chunkNames: "chunks/[name]-[hash]",
        metafile: true,
    });
    // Retire old shared modules only after both entry points build successfully.
    for await (const file of glob("dist/server/chunks/*.js{,.map}")) {
        if (!Object.hasOwn(metafile.outputs, file)) {
            await unlink(file);
        }
    }
} else if (process.argv[2] === "desktop") {
    await Promise.all([
        build({
            ...runtime,
            entryPoints: ["src/desktop/main.ts"],
            outfile: "dist/desktop/main.js",
        }),
        build({
            ...runtime,
            entryPoints: ["src/desktop/preload.ts"],
            outfile: "dist/desktop/preload.cjs",
            format: "cjs",
        }),
    ]);
} else {
    throw new Error("Choose the server or desktop runtime.");
}
