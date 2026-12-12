import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Verify cached archives too. Neither the URL nor the file size authenticates a download.
export async function verifiedDownload(url, sha256) {
    const cache = resolve(".npm-cache", "archives");
    const file = resolve(
        cache,
        `${sha256}-${new URL(url).pathname.split("/").pop()}`,
    );
    const cached = existsSync(file);
    let bytes;
    if (cached) {
        bytes = await readFile(file);
    } else {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Download failed (${response.status}): ${url}`);
        }
        bytes = await response.bytes();
    }
    if (hash("sha256", bytes) !== sha256) {
        throw new Error(`Checksum mismatch for ${file}`);
    }
    if (!cached) {
        await mkdir(cache, { recursive: true });
        await writeFile(file, bytes);
    }
    return file;
}
