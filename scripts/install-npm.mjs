import { execFileSync } from "node:child_process";
import manifest from "../package.json" with { type: "json" };
import { run } from "./run-command.mjs";
import { verifiedDownload } from "./verified-download.mjs";

const version = () =>
    execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
if (version() === manifest.engines.npm) {
    process.exit(0);
}
const archive = await verifiedDownload(
    `https://registry.npmjs.org/npm/-/npm-${manifest.engines.npm}.tgz`,
    "fa0711dd513fa1386bbad3962a292cb813461cb57dedf07d6eb7efe76dffe897",
);
await run("npm", [
    "install",
    "--global",
    "--offline",
    "--ignore-scripts",
    archive,
]);
if (version() !== manifest.engines.npm) {
    throw new Error(`Expected npm ${manifest.engines.npm} after installation.`);
}
