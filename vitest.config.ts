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
            // Measure application logic, including files the tests have not imported yet.
            // UI rendering and process entry points need separate browser/packaged-app coverage.
            include: [
                "src/client/**/*.ts",
                "src/client/features/reader/article/ai-markdown.tsx",
                "src/server/**/*.ts",
                "src/shared/**/*.ts",
                "src/demo/store.ts",
                "src/desktop/youtube-player.ts",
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
