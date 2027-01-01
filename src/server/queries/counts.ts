import type Sqlite from "better-sqlite3";
import type { Feed } from "../../shared/types.js";
import { folderBranchSql } from "./folder-branch.js";
import { visibleClause } from "./visibility.js";

type SubscriptionCounts = Pick<Feed, "totalCount" | "unreadCount">;
export type FeedCounts = ReadonlyMap<number, SubscriptionCounts>;

function visibleDeliveries(filter = "") {
    return `SELECT feeds.id AS feed_id, feeds.folder_id, feed_articles.article_id, library.is_read
    FROM feeds JOIN feed_articles ON feed_articles.feed_id = feeds.id
    JOIN library_articles library ON library.user_id = feeds.user_id
      AND library.article_id = feed_articles.article_id
    WHERE feeds.user_id = @userId ${filter} AND ${visibleClause}`;
}

const totals = `count(*) AS totalCount, count(*) FILTER(WHERE is_read = 0) AS unreadCount`;

// Editing one subscription needs only its own counts, not the whole folder tree.
export function feedCounts(
    sqlite: Sqlite.Database,
    userId: number,
    feedId?: number,
): FeedCounts {
    const filter = feedId === undefined ? "" : "AND feeds.id = @feedId";
    const rows = sqlite
        .prepare<
            [{ userId: number; feedId: number | undefined }],
            SubscriptionCounts & { id: number }
        >(
            `SELECT feed_id AS id, ${totals} FROM (${visibleDeliveries(filter)}) GROUP BY feed_id`,
        )
        .all({ userId, feedId });
    return new Map(rows.map(({ id, ...counts }) => [id, counts]));
}

export function unreadInFolder(
    sqlite: Sqlite.Database,
    userId: number,
    folderId: number,
) {
    const filter = `AND library.is_read = 0 AND feeds.folder_id IN (${folderBranchSql})`;
    return Number(
        sqlite
            .prepare(
                `SELECT count(DISTINCT article_id) FROM (${visibleDeliveries(filter)})`,
            )
            .pluck()
            .get({ userId }, folderId, userId, userId),
    );
}

// A delivery counts in each visible feed but only once in the library
// and in each common ancestor folder.
export function articleCounts(sqlite: Sqlite.Database, userId: number) {
    const rows = sqlite
        .prepare(
            `WITH RECURSIVE descendants(root,id) AS (
           SELECT id,id FROM folders WHERE user_id = @userId
           UNION ALL
           SELECT descendants.root, folders.id
           FROM folders JOIN descendants ON folders.parent_id = descendants.id
           WHERE folders.user_id = @userId
         ), visible AS MATERIALIZED (${visibleDeliveries()})
         SELECT 'feed' AS scope, feed_id AS id, ${totals} FROM visible GROUP BY feed_id
         UNION ALL
         SELECT 'library', NULL, ${totals}
           FROM (SELECT article_id, is_read FROM visible GROUP BY article_id)
         UNION ALL
         SELECT 'folder', root, NULL, count(DISTINCT article_id)
           FROM visible JOIN descendants ON descendants.id = visible.folder_id
           WHERE is_read = 0 GROUP BY root`,
        )
        .all({ userId }) as Array<
        | (SubscriptionCounts & { scope: "feed"; id: number })
        | (SubscriptionCounts & { scope: "library"; id: null })
        | { scope: "folder"; id: number; totalCount: null; unreadCount: number }
    >;
    const feeds = new Map<number, SubscriptionCounts>();
    const folders = new Map<number, number>();
    let all = 0;
    let unread = 0;
    for (const { scope, id, totalCount, unreadCount } of rows) {
        if (scope === "feed") {
            feeds.set(id, { totalCount, unreadCount });
        } else if (scope === "folder") {
            folders.set(id, unreadCount);
        } else {
            all = totalCount;
            unread = unreadCount;
        }
    }
    const saved = Number(
        sqlite
            .prepare(
                "SELECT COUNT(*) FROM library_articles WHERE user_id = ? AND saved_at IS NOT NULL",
            )
            .pluck()
            .get(userId),
    );
    return { feeds, folders, counts: { all, unread, saved } };
}
