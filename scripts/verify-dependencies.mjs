import { access, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

const profile = process.argv[2] ?? "main";
const omitDev = process.argv.includes("--omit-dev");
const modules = await realpath("node_modules");
const directory = dirname(modules);
const manifest = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
);
const lock = JSON.parse(
    await readFile(join(modules, ".package-lock.json"), "utf8"),
);
const expectedName = profile === "main" ? "feedfold" : `feedfold-${profile}`;
if (manifest.name !== expectedName || lock.name !== expectedName) {
    throw new Error(
        `Expected ${expectedName}, found ${manifest.name} in package.json and ${lock.name} in node_modules.`,
    );
}
const installed = await Promise.all(
    Object.entries(lock.packages).map(async ([path, { dev }]) => {
        if (omitDev && dev) {
            throw new Error(`Unexpected development dependency: ${path}`);
        }
        const packagePath = join(directory, path, "package.json");
        const { name, version } = JSON.parse(
            await readFile(packagePath, "utf8"),
        );
        return { path, name, version };
    }),
);
const packagingTool = new RegExp(
    "^(electron-builder|app-builder-lib|app-builder-bin|builder-util|" +
        "builder-util-runtime|dmg-builder|electron-winstaller|7zip-bin|@electron/.*)$",
);
const packagingTools = installed.filter(({ name }) => packagingTool.test(name));
if (["main", "server", "web"].includes(profile)) {
    if (
        packagingTools.length ||
        installed.some(({ name }) => name === "electron")
    ) {
        throw new Error(
            `${profile} contains Electron tools: ${packagingTools.map(({ name }) => name)}`,
        );
    }
}
if (
    profile === "desktop" &&
    packagingTools.some(
        ({ name }) =>
            !name.startsWith("@electron/") || name === "@electron/asar",
    )
) {
    throw new Error("Desktop development contains the packaging tool.");
}
if (["desktop", "packaging"].includes(profile)) {
    await access(join(modules, "electron/path.txt"));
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
    `${profile}: ${installed.length} installed packages; ${packagingTools.length} Electron tools`,
);
