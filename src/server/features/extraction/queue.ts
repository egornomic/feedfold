import type { PublisherClient } from "../../network/publisher.js";
import { extractArticle } from "./article.js";
import type { ExtractionService } from "./service.js";

export class ExtractionQueue {
    private readonly pending: number[] = [];
    private readonly enqueued = new Set<number>();
    private active = 0;
    private stopped = false;
    private idleResolvers: Array<() => void> = [];

    constructor(
        private readonly extractions: ExtractionService,
        private readonly publisher: PublisherClient,
        private readonly concurrency: number,
        private readonly timeoutMs: number,
    ) {}

    start(): void {
        this.refill();
        this.pump();
    }

    private refill(): void {
        if (this.stopped) {
            return;
        }
        for (const articleId of this.extractions.getPendingExtractionIds()) {
            if (this.enqueued.has(articleId)) {
                continue;
            }
            this.enqueued.add(articleId);
            this.pending.push(articleId);
        }
    }

    prioritize(articleId: number): void {
        if (this.stopped) {
            return;
        }
        const queuedIndex = this.pending.indexOf(articleId);
        if (queuedIndex >= 0) {
            this.pending.splice(queuedIndex, 1);
        } else if (this.enqueued.has(articleId)) {
            return;
        } else {
            this.enqueued.add(articleId);
        }
        this.pending.unshift(articleId);
        this.pump();
    }

    private pump(): void {
        while (
            !this.stopped &&
            this.active < this.concurrency &&
            this.pending.length > 0
        ) {
            const articleId = this.pending.shift();
            if (articleId === undefined) {
                break;
            }
            this.active += 1;
            void this.process(articleId).finally(() => {
                this.active -= 1;
                this.enqueued.delete(articleId);
                this.refill();
                this.pump();
            });
        }
        this.resolveIdleIfNeeded();
    }

    private async process(articleId: number): Promise<void> {
        const job = this.extractions.claimExtraction(articleId);
        if (!job) {
            return;
        }
        try {
            await this.extractions.runExtraction(async () => {
                const outcome = await extractArticle(
                    job,
                    this.timeoutMs,
                    this.publisher,
                );
                this.extractions.completeExtraction(job, outcome);
            });
        } catch (error) {
            this.extractions.completeExtraction(job, {
                contentHtml: null,
                imageUrl: null,
                contentSource: null,
                status: "failed",
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    async waitForIdle(): Promise<void> {
        if (this.pending.length === 0 && this.active === 0) {
            return;
        }
        await new Promise<void>((resolve) => this.idleResolvers.push(resolve));
    }

    async stop(): Promise<void> {
        this.stopped = true;
        this.pending.length = 0;
        await this.waitForIdle();
    }

    private resolveIdleIfNeeded(): void {
        if (this.pending.length > 0 || this.active > 0) {
            return;
        }
        const resolvers = this.idleResolvers;
        this.idleResolvers = [];
        for (const resolve of resolvers) {
            resolve();
        }
    }
}
