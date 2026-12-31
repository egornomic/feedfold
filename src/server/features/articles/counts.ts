import type Sqlite from "better-sqlite3";
import type { Feed } from "../../../shared/types.js";
import { visibleClause } from "../rules/visibility.js";

type SubscriptionCounts = Pick<Feed, "totalCount" | "unreadCount">;
export type FeedCounts = ReadonlyMap<number, SubscriptionCounts>;

// Evaluate visibility once per delivery. An article counts in every visible
// feed, but only once in the library or in any common ancestor folder.
export function articleCounts(
    sqlite: Sqlite.Database,
    userId: number,
    feedId?: number,
) {
    const rows = sqlite
        .prepare(
            `WITH RECURSIVE descendants(root,id) AS (
           SELECT id,id FROM folders WHERE user_id = @userId
           UNION ALL
           SELECT descendants.root, folders.id
           FROM folders JOIN descendants ON folders.parent_id = descendants.id
           WHERE folders.user_id = @userId
         ), visible AS MATERIALIZED (
           SELECT feeds.id AS feed_id, feeds.folder_id, library.article_id, library.is_read
           FROM feeds JOIN feed_articles ON feed_articles.feed_id = feeds.id
           JOIN library_articles library ON library.user_id = feeds.user_id
             AND library.article_id = feed_articles.article_id
           WHERE feeds.user_id = @userId ${feedId === undefined ? "" : "AND feeds.id = @feedId"}
             AND ${visibleClause}
         )
         SELECT 'feed' AS scope, feed_id AS id, count(*) AS totalCount,
           count(*) FILTER(WHERE is_read = 0) AS unreadCount
           FROM visible GROUP BY feed_id
         UNION ALL
         SELECT 'library', NULL, count(*), count(*) FILTER(WHERE is_read = 0)
           FROM (SELECT article_id, is_read FROM visible GROUP BY article_id)
         UNION ALL
         SELECT 'folder', root, NULL, count(DISTINCT article_id)
           FROM visible JOIN descendants ON descendants.id = visible.folder_id
           WHERE is_read = 0 GROUP BY root`,
        )
        .all({ userId, feedId: feedId ?? null }) as Array<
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
    return { feeds, folders, all, unread };
}
