import { hash } from "node:crypto";
import {
    access,
    cp,
    mkdir,
    mkdtemp,
    readdir,
    rename,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import manifest from "../package.json" with { type: "json" };
import { run } from "./run-command.mjs";

// Keep signing credentials out of packaging tools and their child processes.
for (const name of [
    "CSC_LINK",
    "CSC_NAME",
    "CSC_KEY_PASSWORD",
    "FEEDFOLD_LOCAL_SIGNING_IDENTITY",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
]) {
    delete process.env[name];
}
const { createPackageWithOptions, getRawHeader } = await import(
    "@electron/asar"
);
const { name, version, main, type } = manifest;
const output = resolve("release", `mac-${process.arch}`);
const app = join(output, `${name}.app`);
const contents = join(app, "Contents");
const resources = join(contents, "Resources");
const bundleId = "com.feedfold.app";

async function packageCode(source) {
    // Use only production tarballs from the signature-checked packaging installation.
    await mkdir(source);
    for (const file of ["package.json", "package-lock.json"]) {
        await cp(join("environments/packaging", file), join(source, file));
    }
    await run(
        "npm",
        [
            "ci",
            "--offline",
            "--ignore-scripts",
            "--omit=dev",
            "--no-fund",
            "--cache",
            resolve(".npm-cache"),
        ],
        { cwd: source },
    );
    await rm(join(source, "package-lock.json"));
    await writeFile(
        join(source, "package.json"),
        JSON.stringify({ name, version, main, type }),
    );
    for (const folder of ["client", "desktop"]) {
        await cp(join("dist", folder), join(source, "dist", folder), {
            recursive: true,
        });
    }
    const archive = join(resources, "app.asar");
    await createPackageWithOptions(source, archive, {
        unpack: "*.node",
        globOptions: {
            ignore: [
                "**/node_modules/.bin/**",
                "**/node_modules/.package-lock.json",
                `**/better-sqlite3/prebuilds/!(darwin-${process.arch}).node`,
            ],
        },
    });
    const integrity = {
        "Resources/app.asar": {
            algorithm: "SHA256",
            hash: hash("sha256", getRawHeader(archive).headerString),
        },
    };
    await run("plutil", [
        "-replace",
        "ElectronAsarIntegrity",
        "-json",
        JSON.stringify(integrity),
        join(contents, "Info.plist"),
    ]);
}

async function renameBundle(directory, original, product, id) {
    const plist = join(directory, "Info.plist");
    await rename(
        join(directory, "MacOS", original),
        join(directory, "MacOS", product),
    );
    for (const [key, value] of Object.entries({
        CFBundleName: product,
        CFBundleDisplayName: product,
        CFBundleExecutable: product,
        CFBundleIdentifier: id,
        CFBundleShortVersionString: version,
        CFBundleVersion: version,
    })) {
        await run("plutil", ["-replace", key, "-string", value, plist]);
    }
}

async function makeApp(stage) {
    await run("ditto", ["node_modules/electron/dist/Electron.app", app]);
    await rm(join(resources, "default_app.asar"));
    await renameBundle(contents, "Electron", name, bundleId);
    await run("plutil", [
        "-replace",
        "LSApplicationCategoryType",
        "-string",
        "public.app-category.news",
        join(contents, "Info.plist"),
    ]);
    const frameworks = join(contents, "Frameworks");
    for (const file of await readdir(frameworks)) {
        if (file.startsWith("Electron Helper") && file.endsWith(".app")) {
            const original = file.slice(0, -4);
            const product = original.replace("Electron", name);
            await renameBundle(
                join(frameworks, file, "Contents"),
                original,
                product,
                `${bundleId}.helper`,
            );
            await rename(
                join(frameworks, file),
                join(frameworks, `${product}.app`),
            );
        }
    }
    const icons = join(stage, "icon.iconset");
    await mkdir(icons);
    for (const size of [16, 32, 128, 256, 512]) {
        for (const scale of [1, 2]) {
            const file = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
            await run(
                "sips",
                [
                    "-Z",
                    String(size * scale),
                    "build-resources/feedfold.png",
                    "--out",
                    join(icons, file),
                ],
                { stdio: "ignore" },
            );
        }
    }
    await run("iconutil", [
        "-c",
        "icns",
        icons,
        "-o",
        join(resources, "electron.icns"),
    ]);
    await packageCode(join(stage, "source"));
    await run("node", [
        "scripts/prepare-browser.mjs",
        "--desktop",
        join(resources, "browser"),
    ]);
    await run("codesign", ["--force", "--deep", "--sign", "-", app]);
    await run("codesign", ["--verify", "--deep", "--strict", app]);
}

await access(main);
await access("dist/client/index.html");
await access("dist/desktop/preload.cjs");
await mkdir(output, { recursive: true });
const stage = await mkdtemp(resolve("release", ".pack-"));
try {
    await rm(app, { recursive: true, force: true });
    await makeApp(stage);
    if (!process.argv.includes("--dir")) {
        const base = resolve("release", `${name}-${version}-${process.arch}`);
        await run("ditto", [
            "-c",
            "-k",
            "--keepParent",
            app,
            `${base}-mac.zip`,
        ]);
        const image = join(stage, "image");
        await mkdir(image);
        await run("ditto", [app, join(image, `${name}.app`)]);
        await symlink("/Applications", join(image, "Applications"));
        await run("diskutil", [
            "image",
            "create",
            "from",
            "--format",
            "UDZO",
            "--volumeName",
            name,
            image,
            `${base}.dmg`,
        ]);
    }
} finally {
    await rm(stage, { recursive: true, force: true });
}
