import { parseArgs } from "node:util";
import { git } from "./source.mjs";

export function verificationOptions(mode, args) {
    const isolated = mode === "ci" || mode === "push";
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            base: { type: "string" },
            seed: { type: "string", default: "197" },
            desktop: { type: "boolean" },
            testNamePattern: { type: "string", short: "t" },
        },
    });
    const seed = Number(values.seed);
    if (!Number.isSafeInteger(seed) || seed < 1) {
        throw new Error("Use a positive integer for --seed.");
    }
    const ref = mode === "push" ? positionals.shift() : "HEAD";
    if (
        !ref ||
        !["fast", "fix", "merge", "ci", "push", "check"].includes(mode) ||
        (!["fast", "fix"].includes(mode) &&
            (positionals.length || values.testNamePattern)) ||
        (isolated && values.base) ||
        (!isolated && values.desktop)
    ) {
        throw new Error("Invalid verification options.");
    }
    const script = ["check", "ci"].includes(mode) ? mode : `verify:${mode}`;
    return {
        mode,
        ref,
        baseRef: values.base ?? "origin/master",
        seed,
        files: positionals,
        pattern: values.testNamePattern,
        isolated,
        full: isolated || mode === "check",
        forceDesktop: values.desktop,
        rerun:
            mode === "push"
                ? ["bash", "scripts/verify.sh", mode, ...args]
                : ["npm", "run", script, "--", ...args],
    };
}

export function planChecks(
    { mode, isolated, full, forceDesktop },
    { commit, base, changed },
) {
    if (forceDesktop && process.platform !== "darwin") {
        throw new Error("Run --desktop on a local Mac.");
    }
    const desktopInputs = [
        /^src\/(client|desktop|server|shared)\//,
        /^(public|build-resources|environments\/(desktop|packaging))\//,
        /^scripts\/[^/]+\.mjs$/,
        /^(package(-lock)?\.json|\.npmrc|\.node-version|index\.html|tsconfig.*\.json|vite\.config\.ts)$/,
    ];
    const desktop =
        isolated &&
        process.platform === "darwin" &&
        (forceDesktop ||
            changed.some((file) =>
                desktopInputs.some((pattern) => pattern.test(file)),
            ));
    const replay =
        mode === "fix" ||
        (isolated &&
            Boolean(
                git(
                    "log",
                    "-1",
                    "--format=%H",
                    "--no-merges",
                    "--extended-regexp",
                    "--grep=^fix(\\([^)]*\\))?!?:",
                    `${base}..${commit}`,
                    "--",
                    "src",
                ),
            ));
    const previous = full
        ? git("describe", "--tags", "--match", "v[0-9]*", "--abbrev=0", base)
        : undefined;
    const skipped = [];
    if (!desktop) {
        skipped.push(
            "macOS packaging and app checks require a local Mac and a desktop change or --desktop.",
        );
    }
    if (!replay) {
        skipped.push(
            "Regression replay runs for application fixes and verify:fix.",
        );
    }
    if (!full) {
        skipped.push(
            "Full coverage, builds, browser smoke and recovery run in check and ci.",
        );
    }
    return { plan: { desktop, replay, previous, coverage: full }, skipped };
}
