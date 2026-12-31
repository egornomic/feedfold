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
        "e83e1a940a6cda44cdc72a07c85da0452997723018761cf560de28cb7d3535c7",
    "mac-x64":
        "92462e2436870bcefffb92ddcfc02d3f6132cd121761d48aa97819ba984b321a",
    linux64: "5a72bbd73f9031eaca95a604d8e0c2a88286bf35109f2036928ca28c0152a430",
    "linux-arm64":
        "92677b97e77ff53aea4b4711b03521179adb880d199b90ba0b838e17273ec5e9",
};
const zip = await verifiedDownload(
    `https://cdn.playwright.dev/builds/cft/${browserVersion}/${platform}/chrome-headless-shell-${platform}.zip`,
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
