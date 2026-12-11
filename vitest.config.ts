import { relative } from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const coverageShard = process.env.FEEDFOLD_COVERAGE_SHARD === "true";

// Approximate seconds from 18 GitHub PR runs, including per-file startup.
// The remaining files averaged 1.5 seconds.
const suiteSeconds: Record<string, number> = {
    "tests/browser/reader-navigation.test.ts": 70,
    "tests/browser/reader-state.test.ts": 69,
    "tests/browser/reader-virtualization.test.ts": 65,
    "tests/browser/reader-motion.test.ts": 46,
    "tests/browser/feed-drag-folders.test.ts": 45,
    "tests/browser/feed-drag-sidebar.test.ts": 45,
    "tests/browser/reader-appearance.test.ts": 35,
    "tests/server/web-feed-browser.test.ts": 25,
    "tests/browser/settings.test.ts": 23,
    "tests/browser/reader-content.test.ts": 22,
    "tests/browser/reader-sync.test.ts": 20,
    "tests/browser/reader-ai-actions.test.ts": 19,
    "tests/server/application-api.test.ts": 15,
    "tests/server/web-feed-api.test.ts": 15,
    "tests/browser/pwa-update.test.ts": 14,
    "tests/client/article-navigation.test.ts": 14,
    "tests/client/reader-events.test.ts": 14,
    "tests/server/publisher-polling.test.ts": 11,
    "tests/browser/web-feed-repair.test.ts": 9,
    "tests/browser/youtube-settings.test.ts": 7,
    "tests/browser/sign-in.test.ts": 7,
    "tests/server/manage-accounts.test.ts": 6,
    "tests/server/feed-subscription.test.ts": 6,
    "tests/client/article-delivery.test.ts": 5,
};

class DistributedSequencer extends BaseSequencer {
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

    override async shard(files: TestSpecification[]) {
        const shard = this.ctx.config.shard;
        if (!shard) {
            return files;
        }
        const suites = files.map((file) => {
            const path = relative(this.ctx.config.root, file.moduleId);
            return { file, path, seconds: suiteSeconds[path] ?? 1.5 };
        });
        // All runners must assign equal-duration files in the same order.
        suites.sort(
            (a, b) => b.seconds - a.seconds || a.path.localeCompare(b.path),
        );
        const totals = Array<number>(shard.count).fill(0);
        const assigned: TestSpecification[] = [];
        for (const { file, seconds } of suites) {
            const shortest = Math.min(...totals);
            const index = totals.indexOf(shortest);
            totals[index] = shortest + seconds;
            if (index === shard.index - 1) {
                assigned.push(file);
            }
        }
        return assigned;
    }
}

export default defineConfig({
    test: {
        sequence: { sequencer: DistributedSequencer },
        environment: "node",
        include: ["tests/**/*.test.ts"],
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
            reporter: coverageShard
                ? []
                : ["text-summary", "html", "json-summary", "lcov"],
            reportOnFailure: true,
            // Enforce the full-suite thresholds after merging every shard's coverage.
            thresholds: coverageShard
                ? {}
                : {
                      statements: 69,
                      branches: 60,
                      functions: 70,
                      lines: 72,
                  },
        },
    },
});
