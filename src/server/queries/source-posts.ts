import type Sqlite from "better-sqlite3";
import { POSTING_GAP_LIMIT } from "../../shared/posting-frequency.js";

export function recentSourcePosts(
    database: Sqlite.Database,
    completedAt: string,
) {
    const statement = database
        .prepare(
            `SELECT posted_at FROM source_posts
       WHERE source_id = ? AND posted_at <= ?
       ORDER BY posted_at DESC LIMIT ?`,
        )
        .pluck();
    return (sourceId: number) =>
        statement.all(sourceId, completedAt, POSTING_GAP_LIMIT + 1) as string[];
}
