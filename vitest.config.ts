import { availableParallelism } from "node:os";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

class BrowserFirstSequencer extends BaseSequencer {
    override async sort(files: TestSpecification[]) {
        const sorted = await super.sort(files);
        // Start slow browser groups first so they do not leave a long tail
        // after other tests finish.
        return sorted.sort(
            (a, b) =>
                Number(b.moduleId.includes("/tests/browser/")) -
                Number(a.moduleId.includes("/tests/browser/")),
        );
    }
}

export default defineConfig({
    test: {
        // Each browser suite starts Vite, Chromium and a local API at the same time.
        maxWorkers: Math.min(8, Math.max(1, availableParallelism() - 1)),
        // Vitest projects do not inherit --maxConcurrency from the command line.
        // Limit simultaneous browser sessions when a suite runs concurrent tests.
        maxConcurrency: 2,
        sequence: { sequencer: BrowserFirstSequencer },
        environment: "node",
        attachmentsDir: "test-results/attachments",
        projects: [
            { extends: true, test: { include: ["tests/**/*.test.ts"] } },
            {
                extends: true,
                test: {
                    include: ["tests/client/*.browser.test.tsx"],
                    browser: {
                        enabled: true,
                        screenshotDirectory: "test-results/browser",
                        provider: playwright(),
                        headless: true,
                        instances: [{ browser: "chromium" }],
                    },
                },
            },
        ],
        restoreMocks: true,
        testTimeout: 10_000,
        coverage: {
            provider: "v8",
            // Vitest 5 needs explicit patterns for components loaded by client tests.
            // The standalone browser suites exercise the lazy settings and editor screens.
            include: [
                "src/client/**/*.ts",
                "src/client/{app,ui,library,session}/**/*.tsx",
                "src/client/features/{auth,landing,navigation,onboarding,reader}/**/*.tsx",
                "src/client/features/feeds/{feed-*,feeds,opml*}.tsx",
                "src/client/features/settings/fields.tsx",
                "src/client/features/rules/rule-presentation.tsx",
                "src/server/**/*.ts",
                "src/shared/**/*.ts",
                "src/demo/{api,client,store,data,articles,feeds,rules}.ts",
                "src/desktop/{api,youtube-player}.ts",
            ],
            exclude: [
                "**/*.d.ts",
                "src/server/index.ts",
                "src/server/manage-accounts.ts",
            ],
            reporter: ["text-summary", "html", "json-summary", "lcov"],
            reportOnFailure: true,
            thresholds: {
                statements: 76,
                branches: 68,
                functions: 73,
                lines: 76,
            },
        },
    },
});
