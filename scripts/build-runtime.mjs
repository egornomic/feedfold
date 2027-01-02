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

async function buildHost(outdir, ...entryPoints) {
    const { metafile } = await build({
        ...runtime,
        entryPoints: [
            ...entryPoints,
            "src/server/features/articles/grouped-worker.ts",
        ],
        outdir,
        entryNames: "[name]",
        splitting: true,
        chunkNames: "chunks/[name]-[hash]",
        metafile: true,
    });
    // Retire old shared modules only after all entry points build successfully.
    for await (const file of glob(`${outdir}/chunks/*.js{,.map}`)) {
        if (!Object.hasOwn(metafile.outputs, file)) {
            await unlink(file);
        }
    }
}

if (process.argv[2] === "server") {
    await buildHost(
        "dist/server",
        "src/server/index.ts",
        "src/server/manage-accounts.ts",
    );
} else if (process.argv[2] === "desktop") {
    await Promise.all([
        buildHost("dist/desktop", "src/desktop/main.ts"),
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
