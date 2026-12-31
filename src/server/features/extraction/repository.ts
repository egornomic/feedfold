import type Sqlite from "better-sqlite3";

export interface ExtractionRecord {
    id: number;
    url: string | null;
}

export interface ExtractionJob extends ExtractionRecord {
    attempt: number;
}

export type ExtractionOutcome = {
    contentHtml: string | null;
    imageUrl: string | null;
    contentSource: "article" | null;
    status: "complete" | "failed";
    error: string | null;
};

export class ExtractionRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly workerId: number,
    ) {}

    getPendingExtractionIds(): number[] {
        return this.sqlite
            .prepare<[], number>(
                `SELECT id FROM articles WHERE extraction_status = 'pending'
                 ORDER BY discovered_at LIMIT 100`,
            )
            .pluck()
            .all();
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
           WHERE id = ? AND extraction_status IN ('feed', 'failed')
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
        return updated > 0;
    }
}
