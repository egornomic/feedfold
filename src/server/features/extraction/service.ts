import type Sqlite from "better-sqlite3";
import type { QuotaService } from "../../quota.js";
import type { RuleRepository } from "../rules/repository.js";
import type {
    ExtractionJob,
    ExtractionOutcome,
    ExtractionRecord,
} from "../shared.js";
import type { ExtractionRepository } from "./repository.js";

const MAX_EXTRACTED_ARTICLE_BYTES = 5 * 1_024 * 1_024;

export class ExtractionService {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly repository: ExtractionRepository,
        private readonly rules: RuleRepository,
        private readonly quotas: QuotaService,
    ) {}

    getPendingExtractions(limit = 100): ExtractionRecord[] {
        return this.repository.getPendingExtractions(limit);
    }

    claimExtraction(id: number): ExtractionJob | undefined {
        return this.repository.claimExtraction(id);
    }

    requestExtraction(userId: number, id: number): boolean {
        return this.sqlite.transaction(() => {
            const requested = this.repository.requestExtraction(userId, id);
            if (!requested) {
                return false;
            }
            this.quotas.consume("article_extraction", userId);
            // The requester needs room for the result. A different reader's
            // quota cannot veto an update to shared public content.
            this.quotas.assertAccountStorage(
                userId,
                0,
                MAX_EXTRACTED_ARTICLE_BYTES,
            );
            this.quotas.assertGlobalStorage(MAX_EXTRACTED_ARTICLE_BYTES);
            return true;
        })();
    }

    runExtraction<T>(task: () => Promise<T>): Promise<T> {
        return this.quotas.runArticleExtraction(task);
    }

    runOutbound<T>(task: () => Promise<T>): Promise<T> {
        return this.quotas.runOutbound(task);
    }

    completeExtraction(job: ExtractionJob, input: ExtractionOutcome): void {
        this.sqlite.transaction(() => {
            if (this.repository.completeExtraction(job, input)) {
                this.rules.recomputeRulesForArticle(job.id);
                this.quotas.assertGlobalStorage();
            }
        })();
    }
}
