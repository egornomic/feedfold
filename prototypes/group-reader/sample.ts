import { createDemoData, type DemoData } from "../../src/demo/fixtures";
import { DemoStore as Store } from "../../src/demo/store";

const sample: Pick<DemoData, "articles" | "feeds" | "folders"> = await fetch(
    "/queue.json",
).then((response) => response.json());

// Rank the sample at its last delivery so that different runs of the
// comparison always have the same order, even after a freshness boundary.
export class DemoStore extends Store {
    constructor() {
        const now = new Date(
            Math.max(
                ...sample.articles.flatMap((row) => [
                    Date.parse(row.publishedAt ?? row.discoveredAt),
                    Date.parse(row.discoveredAt),
                ]),
            ),
        );
        const { settings, aiSettings } = createDemoData(now);
        super(now, {
            ...sample,
            rules: [],
            samples: new Map(),
            settings: {
                ...settings,
                ordering: "balanced",
                sortDirection: "newest",
                showYouTubeDescriptions: false,
                markReadOnScroll: true,
                singleKeyShortcuts: true,
            },
            aiSettings: {
                ...aiSettings,
                features: { articleSummary: null },
                providers: aiSettings.providers.map((provider) => ({
                    ...provider,
                    configured: false,
                })),
            },
        });
    }
}
