import { lstat, realpath, rm, symlink } from "node:fs/promises";
import { join, relative } from "node:path";
import manifest from "../package.json" with { type: "json" };
import { getProfile } from "./profiles.mjs";
import { run } from "./run-command.mjs";

const profile = getProfile(process.argv[2]);
const projectPath = process.cwd();
process.env.npm_config_cache = join(projectPath, ".npm-cache");
if (process.versions.node !== manifest.engines.node) {
    throw new Error(`Use Node ${manifest.engines.node}.`);
}
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
await run(npm, ["--version"]);
const modules = join(projectPath, "node_modules");
const directory = join(projectPath, profile.directory);
if (
    profile.name === "main" &&
    (await lstat(modules).catch(() => null))?.isSymbolicLink()
) {
    await rm(modules);
}
await run(npm, ["ci"], { cwd: directory });
await run(npm, ["audit", "signatures"], { cwd: directory });
if (profile.name !== "main") {
    await rm(modules, { recursive: true, force: true });
    await symlink(
        relative(projectPath, join(directory, "node_modules")),
        modules,
        "junction",
    );
    if (profile.electron) {
        // Electron has no lifecycle hook. Its reviewed installer verifies checksums
        // committed in the exact Electron package before extracting the runtime.
        await run(process.execPath, [join(modules, "electron", "install.js")], {
            env: {
                ...process.env,
                electron_config_cache: join(
                    projectPath,
                    ".npm-cache",
                    "electron",
                ),
            },
        });
    }
}
await run(process.execPath, ["scripts/verify-dependencies.mjs", profile.name]);
console.log(`Active installation: ${await realpath(modules)}`);
