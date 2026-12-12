import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { run } from "./run-command.mjs";
import { verifiedDownload } from "./verified-download.mjs";

const { browsers } = JSON.parse(
    await readFile("node_modules/playwright-core/browsers.json", "utf8"),
);
const { revision, browserVersion } = browsers.find(
    ({ name }) => name === "chromium-headless-shell",
);
const platform =
    process.platform === "darwin"
        ? `mac-${process.arch}`
        : process.arch === "arm64"
          ? "linux-arm64"
          : "linux64";
const hashes = {
    "mac-arm64":
        "cb46a336dbe3d6f1339c5039c3083e4e5dd8e4379710790e34f8f4a865e2452d",
    "mac-x64":
        "608e2b5b1815b45e8bf59c9a381412b62df3ce36f2c182bc04e22fcf04ad53ea",
    linux64: "3cfc2bd00d1bafcf8a68dc74c9c92bb7150ddc8d26ade948a776316e1cec4f14",
    "linux-arm64":
        "b03443e1e1a60d06e07b6cdfe650b8c2bfcbb3db497d2b652f73dc6912f4ae15",
};
const path =
    platform === "linux-arm64"
        ? `dbazure/download/playwright/builds/chromium/${revision}/chromium-headless-shell-linux-arm64.zip`
        : `builds/cft/${browserVersion}/${platform}/chrome-headless-shell-${platform}.zip`;
const zip = await verifiedDownload(
    `https://cdn.playwright.dev/${path}`,
    hashes[platform],
);
const cache =
    process.platform === "darwin"
        ? join(homedir(), "Library/Caches")
        : (process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"));
const root =
    process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(cache, "ms-playwright");
const destination = process.argv.includes("--desktop")
    ? (process.argv[3] ?? "dist/browser")
    : join(root, `chromium_headless_shell-${revision}`);
await mkdir(destination, { recursive: true });
await run("unzip", ["-oq", zip, "-d", destination]);
