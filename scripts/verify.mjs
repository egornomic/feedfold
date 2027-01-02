import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import {
    closeSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { profiles } from "./profiles.mjs";
import { run } from "./run-command.mjs";
import { coverage } from "./verify/coverage.mjs";
import { planChecks, verificationOptions } from "./verify/plan.mjs";
import { exportTree, git, root, source } from "./verify/source.mjs";
import {
    critical,
    fastTests,
    regressionTests,
    runTests,
} from "./verify/tests.mjs";

const [mode, ...args] = process.argv.slice(2);
const results = join(root, "test-results");
mkdirSync(results, { recursive: true });
const directory = mkdtempSync(join(results, `${mode}-`));
const work = mkdtempSync(join(realpathSync(tmpdir()), "feedfold-check-"));
const output = join(results, `${mode}.json`);
const started = Date.now();
const report = {
    mode,
    directory,
    status: "running",
    startedAt: new Date().toISOString(),
    environment: {
        platform: process.platform,
        arch: process.arch,
        os: release(),
        node: process.versions.node,
    },
    steps: [],
    skipped: [],
};
const read = (file) => JSON.parse(readFileSync(file, "utf8"));

function save(file) {
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
    renameSync(temporary, file);
}

async function step(name, perform) {
    const item = { name, status: "running" };
    report.steps.push(item);
    const start = Date.now();
    console.log(`\n== ${name} ==`);
    save(output);
    try {
        const value = await perform(item);
        item.status = "passed";
        return value;
    } catch (error) {
        item.status = "failed";
        item.error = error.message;
        throw error;
    } finally {
        item.durationMs = Date.now() - start;
    }
}

function command(name, ...argv) {
    return step(name, async (item) => {
        item.command = argv;
        item.log = join(directory, `step-${report.steps.length}.log`);
        const log = openSync(item.log, "w");
        try {
            await run(argv[0], argv.slice(1), { stdio: ["ignore", log, log] });
        } finally {
            closeSync(log);
            process.stdout.write(readFileSync(item.log));
        }
    });
}
const npm = (script, ...args) => command(script, "npm", "run", script, ...args);

async function productionChecks(previous, isolated) {
    // Match the Docker build stages without replacing the developer's dependencies.
    if (isolated) {
        await npm("install:profile", "--", "web");
    }
    await npm("build:client");
    await npm("build:demo");
    if (isolated) {
        await npm("install:profile", "--", "server");
    }
    await npm("build:server");

    const old = join(work, "release");
    exportTree(previous, old);
    await command(
        "Production smoke, upgrade and recovery",
        "node",
        "scripts/verify/upgrade.mjs",
        old,
        directory,
    );
    report.upgrade = read(join(directory, "upgrade.json"));
}

async function desktopChecks() {
    await npm("install:profile", "--", "desktop");
    await npm("typecheck:desktop");
    await npm("build:desktop");
    await command(
        "Development app",
        "node",
        "scripts/smoke-packaged-desktop.mjs",
        "--development",
    );
    await npm("install:profile", "--", "packaging");
    await npm("desktop:package:dir");
    await npm("desktop:smoke:packaged");
}

function toolchain() {
    const node = readFileSync(".node-version", "utf8").trim();
    const npm = execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
    // Profiles install separately, but must agree on every shared direct dependency.
    const versions = new Map();
    for (const profile of profiles) {
        const project = read(join(profile.directory, "package.json"));
        if (
            process.versions.node !== node ||
            project.engines.node !== node ||
            project.engines.npm !== npm ||
            project.packageManager !== `npm@${npm}`
        ) {
            throw new Error(
                `${profile.name} requires Node ${project.engines.node} and npm ${project.engines.npm}. Check the toolchain pins and worktree setup.`,
            );
        }
        for (const [name, version] of Object.entries({
            ...project.dependencies,
            ...project.devDependencies,
        })) {
            if (versions.has(name) && versions.get(name) !== version) {
                throw new Error(
                    `${profile.name}: ${name} must be ${versions.get(name)}, found ${version}.`,
                );
            }
            versions.set(name, version);
        }
    }
    Object.assign(report.environment, {
        npm,
        vitest: versions.get("vitest"),
        playwright: versions.get("playwright-core"),
    });
}

async function auditProfiles() {
    // Advisory data can change even when the code does not.
    for (const profile of profiles) {
        await command(
            `Audit ${profile.name}`,
            "npm",
            "audit",
            "--package-lock-only",
            "--audit-level=high",
            "--prefix",
            profile.directory,
        );
    }
}

function verificationCache({ commit, base, tree }) {
    const directory = join(
        git("rev-parse", "--path-format=absolute", "--git-common-dir"),
        "feedfold-ci",
        "verified",
    );
    mkdirSync(directory, { recursive: true });
    const { seed, plan, environment } = report;
    report.fingerprint = hash(
        "sha256",
        JSON.stringify({ commit, base, tree, seed, plan, environment }),
    );
    return join(directory, `${report.fingerprint}.json`);
}

function reuseVerification(cache) {
    if (mode !== "push" || !existsSync(cache)) {
        return false;
    }
    const saved = read(cache);
    if (
        saved.fingerprint !== report.fingerprint ||
        saved.status !== "passed" ||
        !saved.upgrade?.restored ||
        !saved.steps.every((s) => s.status === "passed")
    ) {
        return false;
    }
    report.cached = {
        verifiedAt: saved.startedAt,
        steps: saved.steps.map((s) => s.name),
        report: cache,
    };
    console.log(
        `Already verified ${report.tree} against ${report.base}. Audits passed again.`,
    );
    return true;
}

async function verify() {
    const options = verificationOptions(mode, args);
    const { seed, files, pattern, isolated, full } = options;
    report.seed = seed;
    report.rerun = options.rerun;
    const revision = await step("Resolve source", () => {
        const revision = source(mode, options.ref, options.baseRef);
        Object.assign(report, revision);
        if (mode === "ci" && revision.dirty) {
            throw new Error(
                "Uncommitted files would be omitted. Use npm run check for working files or commit before npm run ci.",
            );
        }
        return revision;
    });
    const { base, tree } = revision;
    if (isolated) {
        const path = join(work, "candidate");
        exportTree(tree, path);
        process.chdir(path);
        process.env.PLAYWRIGHT_BROWSERS_PATH = join(work, "chromium");
    }
    process.env.CI = "true";
    await step("Toolchain", toolchain);
    const { plan, skipped } = await step("Plan checks", () =>
        planChecks(options, revision),
    );
    report.plan = plan;
    report.skipped.push(...skipped);

    let cache;
    if (isolated) {
        await auditProfiles();
        cache = verificationCache(revision);
        if (reuseVerification(cache)) {
            return;
        }
        rmSync(cache, { force: true });
        await npm("install:profile", "--", "main");
        await command(
            "Prepare Chromium",
            "node",
            "scripts/prepare-browser.mjs",
        );
    } else {
        report.skipped.push(
            "Isolated profile installs and fresh dependency audits run in ci.",
        );
        await command(
            "Main profile",
            "node",
            "scripts/verify-dependencies.mjs",
            "main",
        );
    }
    report.chromium = read(
        "node_modules/playwright-core/browsers.json",
    ).browsers.find(
        (browser) => browser.name === "chromium-headless-shell",
    ).browserVersion;
    await npm("typecheck");
    await npm("lint");
    await npm("verify:architecture");
    await command(
        "ShellCheck and actionlint",
        "node",
        "scripts/verify/lint.mjs",
    );

    let target = [];
    let regressions = [];
    if (plan.replay) {
        target = await step("Select regression cases", () =>
            regressionTests(revision, files, pattern, directory),
        );
        regressions = await step("Reproduce on base", (item) =>
            runTests({
                step: item,
                directory,
                name: "base",
                seed,
                args: target,
                before: base,
                work,
            }),
        );
    } else if (mode === "fast") {
        target = files.length
            ? files
            : await step("Select affected tests", () =>
                  fastTests(revision, directory),
              );
        if (pattern) {
            target = [...target, "-t", pattern];
        }
    } else if (mode === "merge") {
        target = critical;
    }
    const passed = await step("Candidate tests", (item) =>
        runTests({
            step: item,
            directory,
            name: "candidate",
            seed,
            args: full ? ["--coverage"] : target,
        }),
    );
    if (plan.replay) {
        await step("Confirm regressions", () => {
            report.regressions = regressions.map((id) => ({
                id,
                before: "failed",
                after: passed.has(id) ? "passed" : "missing",
            }));
            if (regressions.some((id) => !passed.has(id))) {
                throw new Error(
                    "The candidate did not pass every reproduced case.",
                );
            }
            console.log(
                `Verified ${regressions.length} regression cases against ${base} and the candidate.`,
            );
        });
    }
    if (full) {
        if (isolated) {
            const devServer = ".codex/scripts/dev-server.mjs";
            await command(
                "Sign in to the local demo reader",
                "node",
                devServer,
                "start",
            );
            await command(
                "Stop the local demo reader",
                "node",
                devServer,
                "stop",
            );
        }
        await step("Changed code coverage", () => {
            report.coverageSummary = read(
                "coverage/coverage-summary.json",
            ).total;
            report.coverage = coverage(revision);
        });
        await productionChecks(plan.previous, isolated);
    }
    if (plan.desktop) {
        await desktopChecks();
    }
    return cache;
}

try {
    const cache = await verify();
    report.status = "passed";
    report.durationMs = Date.now() - started;
    if (cache) {
        save(cache);
    }
} catch (error) {
    report.status = "failed";
    report.error = error.message;
    console.error(error.message);
    process.exitCode = 1;
} finally {
    process.chdir(root);
    report.durationMs = Date.now() - started;
    save(output);
    save(join(directory, "report.json"));
    rmSync(work, { recursive: true, force: true });
    console.log(`Verification ${report.status}. Report at ${output}`);
}
