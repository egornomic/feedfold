import { WorkerPool } from "../../background/workers.js";
import type { AppDatabase } from "../../database.js";
import type { PublisherClient } from "../../network/publisher.js";
import { extractArticle, extractionFailure } from "./article.js";
import type { ExtractionJob } from "./repository.js";

export class ExtractionQueue {
    // SQLite owns pending work. Only the reader's latest priorities are local.
    private readonly priority: number[] = [];
    private readonly workers: WorkerPool<ExtractionJob>;

    constructor(
        private readonly library: Pick<
            AppDatabase,
            "extractions" | "quotas" | "servicePolicy"
        >,
        private readonly publisher: PublisherClient,
        private readonly timeoutMs: number,
    ) {
        this.workers = new WorkerPool(
            library.servicePolicy.quotas.articleExtractionsConcurrent ?? 2,
            () => this.take(),
            (job) => this.process(job),
        );
    }

    start() {
        this.workers.start();
    }

    prioritize(articleId: number) {
        if (this.workers.stopped) {
            return;
        }
        const index = this.priority.indexOf(articleId);
        if (index !== -1) {
            this.priority.splice(index, 1);
        }
        this.priority.push(articleId);
        this.start();
    }

    private take() {
        const { extractions } = this.library;
        while (this.priority.length) {
            const job = extractions.claimExtraction(this.priority.pop());
            if (job) {
                return job;
            }
        }
        return extractions.claimExtraction();
    }

    private async process(job: ExtractionJob) {
        const { extractions, quotas } = this.library;
        try {
            await quotas.runArticleExtraction(async () => {
                const outcome = await extractArticle(
                    job.url,
                    this.timeoutMs,
                    this.publisher,
                );
                extractions.completeExtraction(job, outcome);
            });
        } catch (error) {
            extractions.completeExtraction(job, extractionFailure(error));
        }
    }

    waitForIdle() {
        return this.workers.waitForIdle();
    }

    stop() {
        this.priority.length = 0;
        return this.workers.stop();
    }
}
