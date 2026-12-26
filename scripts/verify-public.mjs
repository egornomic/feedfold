import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Read only the public entry points and the assets referenced by the tested build.
const origin = process.argv[2];
async function get(path, type) {
    const response = await fetch(new URL(path, origin), {
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
    });
    assert.equal(response.status, 200, `${path} returned ${response.status}`);
    assert.match(response.headers.get("content-type") ?? "", type, path);
    return response;
}

for (const [prefix, build] of [
    ["/", "dist/client"],
    ["/demo/", "dist/demo"],
]) {
    const html = await readFile(join(build, "index.html"), "utf8");
    const page = await (await get(prefix, /text\/html/)).text();
    for (const [pattern, type] of [
        [/<script type="module" [^>]*src="([^"]+)"/, /javascript/],
        [/<link rel="stylesheet" [^>]*href="([^"]+)"/, /text\/css/],
    ]) {
        const path = html.match(pattern)?.[1];
        assert(
            path?.startsWith(`${prefix}assets/`),
            `Missing entry in ${build}`,
        );
        assert.equal(
            page.match(pattern)?.[1],
            path,
            `Stale entry on ${prefix}`,
        );
        const local = await readFile(join(build, path.slice(prefix.length)));
        const bytes = await (await get(path, type)).bytes();
        assert.equal(hash("sha256", bytes), hash("sha256", local), path);
        console.log(`Verified ${path}`);
    }
}
