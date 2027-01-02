import { access, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getProfile } from "./profiles.mjs";

async function read(path) {
    return JSON.parse(await readFile(path, "utf8"));
}

const profile = getProfile(process.argv[2]);
const omitDev = process.argv.includes("--omit-dev");
// A local profile links node_modules. Docker installs in its build directory.
// Always use the current checkout's manifest and lock, even for linked modules.
const directory = (await lstat("node_modules")).isSymbolicLink()
    ? profile.directory
    : ".";
const manifest = await read(join(directory, "package.json"));
const lock = await read(join(directory, "package-lock.json"));
const tree = await read("node_modules/.package-lock.json");
const expectedName = profile.packageName;
if (manifest.name !== expectedName || tree.name !== expectedName) {
    throw new Error(
        `Expected ${expectedName}, found ${manifest.name} in package.json and ${tree.name} in node_modules.`,
    );
}
const installed = await Promise.all(
    Object.keys(tree.packages).map(async (path) => {
        const pinned = lock.packages[path];
        if (!pinned) {
            throw new Error(`${path} is missing from package-lock.json.`);
        }
        if (omitDev && pinned.dev) {
            throw new Error(`Unexpected development dependency: ${path}`);
        }
        const { name, version } = await read(join(path, "package.json"));
        if (version !== pinned.version) {
            throw new Error(
                `${path}: expected ${pinned.version}, got ${version}`,
            );
        }
        return { path, name, version };
    }),
);
const packagingTool = new RegExp(
    "^(electron-builder|app-builder-lib|app-builder-bin|builder-util|" +
        "builder-util-runtime|dmg-builder|electron-winstaller|7zip-bin|@electron/.*)$",
);
const packagingTools = installed.filter(({ name }) => packagingTool.test(name));
if (
    !profile.electron &&
    (packagingTools.length || installed.some(({ name }) => name === "electron"))
) {
    throw new Error(
        `The ${profile.name} profile must not include Electron or packaging tools.`,
    );
}
if (
    profile.name === "desktop" &&
    packagingTools.some(
        ({ name }) =>
            !name.startsWith("@electron/") || name === "@electron/asar",
    )
) {
    throw new Error("Desktop development contains the packaging tool.");
}
if (profile.electron) {
    await access("node_modules/electron/path.txt");
}
const versions = new Map(installed.map(({ path, version }) => [path, version]));
const required = {
    ...manifest.dependencies,
    ...(omitDev ? {} : manifest.devDependencies),
};
for (const [name, version] of Object.entries(required)) {
    const actual = versions.get(`node_modules/${name}`);
    if (actual !== version) {
        throw new Error(
            `${name}: expected ${version}, got ${actual ?? "missing"}`,
        );
    }
}
console.log(
    `${profile.name}: ${installed.length} installed packages; ${packagingTools.length} Electron tools`,
);
