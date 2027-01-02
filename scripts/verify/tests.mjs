import {
    cpSync,
    existsSync,
    readdirSync,
    readFileSync,
    symlinkSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { run } from "../run-command.mjs";
import { changedLines, exportTree } from "./source.mjs";

const vitest = "node_modules/vitest/vitest.mjs";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));

// These run without a browser on the short Linux merge check.
export const critical = [
    "tests/server/auth.test.ts",
    "tests/server/migrations.test.ts",
    "tests/server/saved-articles.test.ts",
    "tests/server/static-hosting.test.ts",
    "tests/client/reader-state.test.ts",
    "tests/shared/x.test.ts",
];

const testFile = /\.test\.tsx?$/;

// These tests run a script, start a worker or build a separate browser bundle.
// Vitest sees the test, but cannot follow the import across that boundary.
const externalInputs = {
    "tests/demo/seed.test.ts": /^\.codex\/scripts\/seed-database\.ts$/,
    "tests/server/manage-accounts.test.ts":
        /^src\/server\/manage-accounts\.ts$/,
    "tests/server/concurrent-workers.test.ts":
        /^tests\/helpers\/(commit-edit|move-feed|publish-report)\.ts$/,
    "tests/client/browser-ai-keys.test.ts": /^src\/client\/api\//,
};

// Vitest cannot follow imports through a separate Vite server and browser.
// Each flow names the application paths that affect it. Run new flows on
// application changes until their scope is known.
const requests =
    /client\/api\/(api[.-]|browser-|http-request)|shared\/api\/(operations|error|fields|reading-inputs)/;
const account = [requests, /auth|session|account-(api|routes|actions)/];
const library =
    /library\/(queries|cache|invalidation|use-library)|server\/queries\//;
const ordering =
    /queue-refresh|ordering-options|reading\/ordering|reading-options/;
const navigation = [
    library,
    ordering,
    /navigation|shortcuts|sidebar|app-shell|reader-state|article-(queue|detail|search)|library-dialog|feed-actions|ui\/dialog|reader-toolbar|library\/(folders|edits)/,
];
const filters = [library, /content-filter|rules|rule-matching/];
const ai = [requests, /\/ai[/.-]|prompt|settings\/(account|settings)/];

const browserFlows = {
    "reader-state": [
        library,
        /reader|shared\/reading|client\/(api|app|library|session)|server\/features\/articles/,
    ],
    "reader-content": [
        /reader\/article\/|article-detail|reader\.css|overlays\.css|shared\/x\.ts|server\/content\//,
    ],
    "article-controls": [
        /article-(images|html|media|body|document|preload|enrichment)|footnotes|image-lightbox|code-block|post-media|telegram|server\/content\/|platform\/clipboard|reader\/interaction\//,
    ],
    "reader-appearance": [
        /preferences|appearance|browser-storage|(?:reader|ui|app)\/.*\.css|client\/styles\//,
    ],
    "reader-virtualization": [/reader\/views\/|reading-position|article-queue/],
    "reader-download": [
        /extraction|article-(content|detail|enrichment|action-bar|body)|shortcuts/,
    ],
    "reader-sync": [
        ...filters,
        /sync|delivery|reader-events|refresh|ingestion|library\/(article-state|article-edits)/,
    ],
    "reader-motion": [
        /gesture|motion|transition|swipe|(?:navigation|reader)\/.*\.css/,
    ],
    "reader-navigation": navigation,
    "library-navigation": navigation,
    "keyboard-shortcuts": [
        /shortcut|navigation\/jump|preferences|settings\/(reading|appearance)|reader-toolbar|article-(action-bar|group)|service-policy/,
    ],
    "sign-in": [...account, /landing|entry-motion|onboarding|feeds/],
    onboarding: [...account, /onboarding|rules|youtube|use-library|opml/],
    invitations: [
        ...account,
        /invitation|settings\/(account|settings)|library\/settings/,
    ],
    "account-session": [
        ...account,
        /onboarding|browser-storage|reader-events|sidebar|ai-vault|library\/settings|settings\/(account|security|passkeys)/,
    ],
    settings: [
        /settings|library-dialog|(?:menus|dialog|pages|segmented-control)\.css/,
    ],
    "feed-drag": [
        /feeds|folders|feed-drag|dropdown|(?:menus|overlays)\.css|sidebar/,
    ],
    "add-feed": [/feeds|onboarding|feed-(options|preview|identity)/],
    "web-feed-repair": [/feeds|onboarding|web-feed|feed-status/],
    "feed-settings": [
        ordering,
        /feeds|feed-(filters|settings|status|options)|shared\/x\.ts/,
    ],
    opml: [requests, /opml|settings\/feeds|feeds\/feeds/],
    "youtube-settings": [/youtube/],
    "content-filters": filters,
    "rule-editor": filters,
    "reader-ai-actions": [
        ...ai,
        /article-(ai|enrichment|action-bar)|use-(summaries|translations|article-panels)/,
    ],
    "ai-prompts": [...ai, /library\/settings/],
    "pwa-update": [
        /client\/(worker|platform\/updates|app\/(entry|application-boundary))|static-files|vite\.config/,
    ],
};

export async function fastTests(source, directory) {
    const list = join(directory, "affected.json");
    await run(process.execPath, [
        vitest,
        "list",
        "--filesOnly",
        `--changed=${source.base}`,
        `--json=${list}`,
    ]);
    // Global configuration changes make Vitest select the entire suite.
    // Keep fast checks focused. The full run always covers every suite.
    const global = source.changed.some((path) =>
        /^(package(-lock)?\.json|vite(st)?\.config\.ts|tsconfig.*\.json)$/.test(
            path,
        ),
    );
    // A shared server import reaches every browser suite. For test helpers
    // the import graph tells us which real browser flows use the helper.
    const helperChanged = source.changed.some(
        (file) =>
            /^tests\/(browser|helpers)\//.test(file) && !testFile.test(file),
    );
    const files = new Set(global ? critical : []);
    for (const [file, input] of Object.entries(externalInputs)) {
        if (source.changed.some((path) => input.test(path))) {
            files.add(file);
        }
    }
    for (const test of read(list)) {
        const file = relative(process.cwd(), test.file);
        if (
            source.changed.includes(file) ||
            (!global && (helperChanged || !file.startsWith("tests/browser/")))
        ) {
            files.add(file);
        }
    }
    const inputs = source.changed.filter(
        (file) => file.startsWith("src/") || file === "vite.config.ts",
    );
    if (inputs.length) {
        const changed = (pattern) =>
            inputs.some((input) => pattern.test(input));
        for (const file of readdirSync("tests/browser").filter((name) =>
            testFile.test(name),
        )) {
            const patterns = browserFlows[file.replace(testFile, "")];
            if (!patterns || patterns.some(changed)) {
                files.add(`tests/browser/${file}`);
            }
        }
    }
    return files.size ? [...files] : critical;
}

export async function regressionTests(source, files, pattern, directory) {
    const selected = files.length
        ? files
        : source.changed.filter(
              (file) => testFile.test(file) && existsSync(file),
          );
    if (!selected.length) {
        throw new Error(
            "Specify a regression test with npm run verify:fix -- tests/path.test.ts -t 'case name'.",
        );
    }
    if (pattern) {
        return [...selected, "-t", pattern];
    }
    if (files.length) {
        return files;
    }
    const list = join(directory, "cases.json");
    await run(process.execPath, [
        vitest,
        "list",
        ...selected,
        // Collect the cases Vitest actually runs. Static parsing can mistake
        // helper calls for tests and misplace parameterized cases.
        "--no-staticParse",
        "--includeTaskLocation",
        `--json=${list}`,
    ]);
    // Reindenting a block can make Git pair repeated lines from different tests.
    // Match the surrounding code before locating new test declarations.
    const added = new Map(
        selected.map((file) => [
            file,
            changedLines(source, file, { ignoreSpaceChange: true }),
        ]),
    );
    const locations = new Set();
    for (const test of read(list)) {
        const file = relative(process.cwd(), test.file);
        if (added.get(file)?.has(test.location?.line)) {
            // Vitest lists TSX source lines, but Chromium runs the transformed component.
            locations.add(
                file.endsWith(".browser.test.tsx")
                    ? file
                    : `${file}:${test.location.line}`,
            );
        }
    }
    // A fix can also strengthen an existing expectation without adding a test.
    return locations.size ? [...locations] : selected;
}

function testOutcomes(result, cwd) {
    const passed = new Set();
    const failures = [];
    let assertionsOnly = true;
    for (const suite of result.testResults) {
        const file = relative(cwd, suite.name);
        const beforeSuite = failures.length;
        for (const test of suite.assertionResults) {
            const id = `${file} > ${test.fullName}`;
            if (test.status === "passed") {
                passed.add(id);
            }
            if (test.status !== "failed") {
                continue;
            }
            const browser = test.meta.browser;
            failures.push({
                id,
                message: (browser?.message ?? test.failureMessages[0])?.split(
                    "\n",
                )[0],
                diagnostics: browser?.diagnostics,
                screenshot: browser?.screenshot,
            });
            assertionsOnly &&=
                test.failureMessages.length > 0 &&
                test.failureMessages.every(
                    (message) =>
                        message.startsWith("AssertionError:") ||
                        // Vitest wraps poll and rejects mismatches in a plain Error.
                        (message.startsWith("Error: expected ") &&
                            (message.includes("__VITEST_POLL_CHAIN__") ||
                                message.includes("__VITEST_REJECTS__"))),
                );
        }
        if (failures.length === beforeSuite && suite.status === "failed") {
            failures.push({ id: file, message: suite.message?.split("\n")[0] });
            assertionsOnly = false;
        }
    }
    return { passed, failures, assertionsOnly };
}

export async function runTests({
    directory,
    name,
    args,
    seed,
    before,
    step,
    work,
}) {
    let cwd = process.cwd();
    if (before) {
        cwd = join(work, "previous");
        exportTree(before, cwd);
        // Keep the cases, fixtures, runner and installed libraries identical on both sides.
        cpSync("tests", join(cwd, "tests"), { recursive: true });
        cpSync("vitest.config.ts", join(cwd, "vitest.config.ts"));
        symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
    }
    const output = join(directory, `${name}.json`);
    step.results = output;
    const command = [
        vitest,
        "run",
        ...args,
        "--sequence.shuffle.tests",
        `--sequence.seed=${seed}`,
    ];
    step.command = ["node", ...command];
    let failure;
    try {
        await run(
            process.execPath,
            [
                ...command,
                ...(before ? [] : ["--reporter=default"]),
                "--reporter=json",
                `--outputFile.json=${output}`,
            ],
            {
                cwd,
                env: {
                    ...process.env,
                    FEEDFOLD_TEST_ARTIFACTS: join(directory, name),
                },
            },
        );
    } catch (error) {
        if (!existsSync(output)) {
            throw error;
        }
        failure = error;
    }
    const result = read(output);
    const { passed, failures, assertionsOnly } = testOutcomes(result, cwd);
    step.tests = {
        passed: result.numPassedTests,
        failed: result.numFailedTests,
        skipped: result.numPendingTests,
        failures,
    };
    if (before) {
        if (!failure || !failures.length || !assertionsOnly) {
            throw new Error(
                "The previous version must fail a behavior assertion. Passing, missing tests, setup errors and timeouts do not prove a fix.",
            );
        }
        for (const { id, message } of failures) {
            console.log(`Reproduced ${id}\n${message}`);
        }
        return failures.map((f) => f.id);
    }
    if (failure) {
        throw failure;
    }
    if (!passed.size) {
        throw new Error("No tests ran.");
    }
    return passed;
}
