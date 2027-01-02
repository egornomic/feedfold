import type { Database } from "better-sqlite3";
import { WorkerPool } from "../../background/workers.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import type { PublisherClient } from "../../network/publisher.js";
import type { QuotaService } from "../../quota.js";
import { extractArticle, extractionFailure } from "./article.js";
import type { ExtractionJob, ExtractionRepository } from "./repository.js";

export class ExtractionQueue {
    // SQLite owns pending work. Only the reader's latest priorities are local.
    private readonly priority: number[] = [];
    private readonly workers: WorkerPool<ExtractionJob>;

    constructor(
        database: Database,
        private readonly extractions: ExtractionRepository,
        private readonly quotas: QuotaService,
        private readonly publisher: PublisherClient,
        private readonly timeoutMs: number,
        private readonly xMirrors: XMirrors,
    ) {
        this.workers = new WorkerPool(
            database,
            quotas.concurrentLimit("article_extraction") ?? 2,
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
        while (this.priority.length) {
            const job = this.extractions.claimExtraction(this.priority.at(-1));
            this.priority.pop();
            if (job) {
                return job;
            }
        }
        return this.extractions.claimExtraction();
    }

    private async process(job: ExtractionJob) {
        try {
            await this.quotas.runArticleExtraction(async () => {
                const outcome = await extractArticle(
                    job.url,
                    this.timeoutMs,
                    this.publisher,
                    this.xMirrors,
                );
                await this.workers.save(() =>
                    this.extractions.completeExtraction(job, outcome),
                );
            });
        } catch (error) {
            const failure = extractionFailure(error);
            await this.workers.saveFailure(() =>
                this.extractions.completeExtraction(job, failure),
            );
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
