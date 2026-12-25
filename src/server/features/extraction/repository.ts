import type Sqlite from "better-sqlite3";
import type {
    ExtractionJob,
    ExtractionOutcome,
    ExtractionRecord,
} from "../shared.js";

export class ExtractionRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly workerId: number,
    ) {}

    getPendingExtractions(limit = 100): ExtractionRecord[] {
        return this.sqlite
            .prepare<[number], ExtractionRecord>(
                `SELECT id, url FROM articles WHERE extraction_status = 'pending'
                 ORDER BY discovered_at LIMIT ?`,
            )
            .all(limit);
    }

    // Only the worker that claimed this attempt can finish it. A publisher
    // edit may cancel the request and a reader may start another one.
    claimExtraction(id: number): ExtractionJob | undefined {
        return this.sqlite
            .prepare<[number, number], ExtractionJob>(
                `UPDATE articles
                 SET extraction_status = 'processing', extraction_attempt = extraction_attempt + 1,
                     extraction_worker = ?
                 WHERE id = ? AND extraction_status = 'pending'
                 RETURNING id, url, extraction_attempt AS attempt`,
            )
            .get(this.workerId, id);
    }

    requestExtraction(userId: number, id: number): boolean {
        return (
            this.sqlite
                .prepare(
                    `UPDATE articles
           SET extraction_status = 'pending', extraction_error = NULL
           WHERE id = ? AND extraction_status != 'processing'
             AND NOT (extraction_status = 'complete' AND content_html IS NOT NULL)
             AND EXISTS (
               SELECT 1 FROM library_articles
             WHERE library_articles.article_id = articles.id AND library_articles.user_id = ?
             )`,
                )
                .run(id, userId).changes > 0
        );
    }

    completeExtraction(
        { id, attempt }: ExtractionJob,
        input: ExtractionOutcome,
    ): boolean {
        const updated = this.sqlite
            .prepare(
                `UPDATE articles
         SET content_html = ?, image_url = COALESCE(?, image_url), content_source = ?,
             extraction_status = ?, extraction_error = ?,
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
        return updated > 0;
    }
}
