import type Sqlite from "better-sqlite3";
import type { QuotaService } from "../../quota.js";
import { writeTransaction } from "../../sqlite.js";
import type { RuleMatches } from "../rules/matches.js";
import {
    type ExtractionOutcome,
    MAX_EXTRACTED_ARTICLE_BYTES,
} from "./article.js";

export interface ExtractionJob {
    id: number;
    url: string | null;
    attempt: number;
}

export class ExtractionRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly workerId: number,
        private readonly matches: RuleMatches,
        private readonly quotas: QuotaService,
    ) {}

    // Only the worker that claimed this attempt can finish it. A publisher
    // edit may cancel the request and a reader may start another one.
    claimExtraction(id?: number): ExtractionJob | undefined {
        return this.sqlite
            .prepare<[number, number | null], ExtractionJob>(
                `UPDATE articles
                 SET extraction_status = 'processing', extraction_attempt = extraction_attempt + 1,
                     extraction_worker = ?
                 WHERE id = coalesce(?, (
                     SELECT id FROM articles WHERE extraction_status='pending'
                     ORDER BY discovered_at LIMIT 1
                 )) AND extraction_status='pending'
                 RETURNING id, url, extraction_attempt AS attempt`,
            )
            .get(this.workerId, id ?? null);
    }

    requestExtraction(userId: number, id: number): boolean {
        return writeTransaction(this.sqlite, () => {
            const requested =
                this.sqlite
                    .prepare(
                        `UPDATE articles
           SET extraction_status = 'pending', extraction_error = NULL
           WHERE id = ? AND extraction_status IN ('feed', 'failed')
             AND EXISTS (
               SELECT 1 FROM library_articles
             WHERE library_articles.article_id = articles.id AND library_articles.user_id = ?
             )`,
                    )
                    .run(id, userId).changes > 0;
            if (!requested) {
                return false;
            }
            this.quotas.consume("article_extraction", userId);
            // The requester needs room for the result. A different reader's
            // quota cannot veto an update to shared public content.
            this.quotas.assertAccountStorage(
                userId,
                MAX_EXTRACTED_ARTICLE_BYTES,
            );
            this.quotas.assertGlobalStorage(MAX_EXTRACTED_ARTICLE_BYTES);
            return true;
        });
    }

    completeExtraction(
        { id, attempt }: ExtractionJob,
        input: ExtractionOutcome,
    ): void {
        writeTransaction(this.sqlite, () => {
            const updated = this.sqlite
                .prepare(
                    `UPDATE articles
         SET content_html = ?, image_url = COALESCE(?, image_url), content_source = ?,
             extraction_status = ?, extraction_error = ?, extraction_worker = NULL,
             content_revision = content_revision +
               CASE WHEN ? = 'complete'
                          AND (content_html IS NOT ? OR content_source IS NOT ?)
                    THEN 1 ELSE 0 END
         WHERE id = ? AND extraction_attempt = ? AND extraction_status = 'processing'`,
                )
                .run(
                    input.contentHtml,
                    input.imageUrl,
                    input.contentSource,
                    input.status,
                    input.error,
                    input.status,
                    input.contentHtml,
                    input.contentSource,
                    id,
                    attempt,
                ).changes;
            // The server limit may have been lowered since this job was
            // queued. A failed download adds no article text to check or match.
            if (updated > 0 && input.status === "complete") {
                this.matches.updateArticles([id]);
                this.quotas.assertGlobalStorage();
            }
        });
    }
}
