import { run } from "./run-command.mjs";
import { verifiedDownload } from "./verified-download.mjs";

const archive = await verifiedDownload(
    "https://registry.npmjs.org/npm/-/npm-12.1.0.tgz",
    "f08e674e31eb99931df2297aa55c274bf9bebd90679dad57fdbe9683907a3325",
);
await run("npm", [
    "install",
    "--global",
    "--offline",
    "--ignore-scripts",
    archive,
]);
