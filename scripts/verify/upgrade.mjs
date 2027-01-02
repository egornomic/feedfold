import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
    copyFile,
    readFile,
    realpath,
    symlink,
    writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Sqlite from "better-sqlite3";
import { chromium } from "playwright-core";
import manifest from "../../package.json" with { type: "json" };
import { run } from "../run-command.mjs";

// The caller exports the most recent release into a new temporary directory.
const [old, output] = process.argv.slice(2);
const previous = join(old, ".codex/runtime/feedfold.db");
const candidate = join(old, "candidate.db");
const backup = join(old, "backup.db");
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = String(socket.address().port);
socket.close();
await once(socket, "close");
const baseURL = `http://127.0.0.1:${port}`;

let server;
async function stop() {
    if (server?.exitCode === null) {
        const done = once(server, "exit");
        server.kill("SIGTERM");
        await done;
    }
}

async function start(build, path, mode = "open") {
    await stop();
    server = spawn(process.execPath, [join(build, "dist/server/index.js")], {
        stdio: ["ignore", "ignore", "pipe"],
        env: {
            NODE_ENV: "production",
            HOST: "127.0.0.1",
            PORT: port,
            DATABASE_PATH: path,
            FEEDFOLD_REGISTRATION_MODE: mode,
            FEEDFOLD_MAX_ACCOUNTS: "1",
            FEEDFOLD_PUBLIC_ORIGIN: baseURL,
        },
    });
    let error = "";
    server.stderr.on("data", (chunk) => {
        error += chunk;
    });
    for (let i = 0; i < 200; i++) {
        if (server.exitCode !== null) {
            if (mode === "invalid" && server.exitCode !== 0) {
                assert.match(error, /FEEDFOLD_REGISTRATION_MODE must be/);
                return;
            }
            throw new Error(`Server startup failed. ${error}`);
        }
        if (
            await fetch(`${baseURL}/health`)
                .then((r) => r.ok)
                .catch(() => false)
        ) {
            assert.notEqual(
                mode,
                "invalid",
                "An invalid deployment accepted requests.",
            );
            return;
        }
        await delay(50);
    }
    throw new Error("The production server did not start within ten seconds.");
}

function schema(path) {
    const db = new Sqlite(path, { readonly: true });
    try {
        assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
        assert.deepEqual(db.pragma("foreign_key_check"), []);
        return db.prepare("SELECT MAX(version) FROM migrations").pluck().get();
    } finally {
        db.close();
    }
}

async function snapshot(request) {
    const get = async (path) => {
        const response = await request.get(path);
        assert.equal(response.status(), 200, path);
        return response.json();
    };
    const { user } = await get("/api/auth/session");
    const { counts } = await get("/api/bootstrap");
    const result = { user, counts };
    for (const state of ["all", "saved", "unread"]) {
        const { articles } = await get(`/api/articles?state=${state}`);
        result[state] = articles
            .map(({ id, isRead, isSaved, title }) => ({
                id,
                isRead,
                isSaved,
                title,
            }))
            .sort((a, b) => a.id - b.id);
    }
    return result;
}

// The isolated server build uses a different lock from the root development profile.
const modules = await realpath("node_modules");
const lock = await readFile(join(modules, "..", "package-lock.json"));
if (lock.equals(await readFile(join(old, "package-lock.json")))) {
    await symlink(modules, join(old, "node_modules"));
} else {
    // Build both releases on the same runtime. Keep the archived dependency lock intact.
    const path = join(old, "package.json");
    const release = JSON.parse(await readFile(path, "utf8"));
    release.engines = manifest.engines;
    release.packageManager = manifest.packageManager;
    await writeFile(path, JSON.stringify(release));
    await run("npm", ["run", "install:profile", "--", "main"], { cwd: old });
}
await run("npm", ["run", "build"], { cwd: old });
await run(
    process.execPath,
    ["--import", "tsx", ".codex/scripts/seed-database.ts"],
    { cwd: old },
);

const browser = await chromium.launch();
const context = await browser.newContext({ baseURL });
context.setDefaultTimeout(10_000);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
    await start(".", join(old, "empty.db"));
    await run(process.execPath, ["scripts/verify-public.mjs", baseURL]);
    await run(process.execPath, [".github/smoke-web.mjs"], {
        env: { ...process.env, PORT: port, FEEDFOLD_TEST_ARTIFACTS: output },
    });
    await start(old, previous);
    const login = await context.request.post("/api/auth/login", {
        data: { username: "demo", password: "demo" },
    });
    assert.equal(login.status(), 200);
    const before = await snapshot(context.request);
    assert(
        before.counts.unread > 0 &&
            before.counts.saved > 0 &&
            before.counts.all > before.counts.unread,
    );
    await page.goto("/articles/saved");
    const savedArticle = page
        .getByRole("button", {
            name: `Open ${before.saved[0].title}`,
            exact: true,
        })
        .first();
    await savedArticle.waitFor();
    await page.waitForFunction(
        () => navigator.serviceWorker.controller?.state === "activated",
    );
    await stop();
    const db = new Sqlite(previous, { readonly: true });
    try {
        await db.backup(backup);
    } finally {
        db.close();
    }
    const originalSchema = schema(backup);

    await copyFile(backup, candidate);
    await start(".", candidate);
    const upgradedSchema = schema(candidate);
    assert.deepEqual(await snapshot(context.request), before);
    const html = await readFile("dist/client/index.html", "utf8");
    const script = html.match(/<script [^>]*src="([^"]+)"/)[1];
    const worker = await readFile("dist/client/sw.js");
    const previousWorker = await readFile(join(old, "dist/client/sw.js"));
    const workerChanged = !worker.equals(previousWorker);
    if (workerChanged) {
        await page.evaluate(async () => {
            const changed = new Promise((resolve) =>
                navigator.serviceWorker.addEventListener(
                    "controllerchange",
                    resolve,
                    { once: true },
                ),
            );
            await (await navigator.serviceWorker.ready).update();
            await changed;
        });
    }
    // The running release stays open until the reader chooses to reload.
    await page.reload();
    assert.equal(
        await page.locator('script[type="module"]').getAttribute("src"),
        script,
    );
    await savedArticle.waitFor();
    assert.equal(new URL(page.url()).pathname, "/articles/saved");

    await page.goto("/articles/all");
    const save = page.getByRole("button", { name: /^Save / }).first();
    const title = (await save.getAttribute("aria-label")).slice(5);
    const saved = page.waitForResponse(
        (r) => r.request().method() === "PATCH" && r.url().endsWith("/state"),
    );
    await save.click();
    assert((await saved).ok());
    await start(".", candidate);
    await page.goto("/articles/saved");
    await page.reload();
    await page
        .getByRole("button", { name: `Open ${title}`, exact: true })
        .first()
        .waitFor();
    assert.equal(
        (await snapshot(context.request)).counts.saved,
        before.counts.saved + 1,
    );
    assert.deepEqual(errors, []);
    await page.close();

    // A bad configuration can stop startup after a migration commits.
    const rejected = join(old, "rejected.db");
    await copyFile(backup, rejected);
    await start(".", rejected, "invalid");
    assert.equal(schema(rejected), upgradedSchema);
    const restored = join(old, "restored.db");
    await copyFile(backup, restored);
    await start(old, restored);
    assert.equal(schema(restored), originalSchema);
    assert.deepEqual(await snapshot(context.request), before);
    const result = {
        originalSchema,
        upgradedSchema,
        counts: before.counts,
        workerChanged,
        readerReloaded: true,
        savePersisted: true,
        restored: true,
    };
    console.log("Upgrade and recovery passed", result);
    await writeFile(
        join(output, "upgrade.json"),
        JSON.stringify(result, null, 2),
    );
} catch (error) {
    if (!page.isClosed()) {
        await page.screenshot({ path: join(output, "upgrade.png") });
    }
    throw error;
} finally {
    await stop();
    await browser.close();
}
