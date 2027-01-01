import type Sqlite from "better-sqlite3";
import type { ArticleQuery } from "../../../shared/api/inputs.js";
import { averagePostingGap } from "../../../shared/posting-frequency.js";
import {
    articleOrdering,
    type FolderOrder,
    type ReadingOrder,
    type StoryHeadline,
    savedStream,
} from "../../../shared/reading/ordering.js";
import type { AppSettings, Feed } from "../../../shared/types.js";
import { recentSourcePosts } from "../../queries/source-posts.js";
import { now, toBoolean } from "../../sqlite.js";
import { articleDateSql, selectArticles } from "./selection.js";

const headlineColumns = `articles.id, articles.title, articles.url,
    articles.source_id AS sourceId, ${articleDateSql} AS date,
    CASE WHEN articles.published_at IS NOT NULL THEN articles.x_post_kind END AS xPostKind,
    articles.x_quoted_id AS xQuotedId, articles.x_thread_id AS xThreadId,
    articles.media_json IS NOT NULL AS hasMedia`;

type HeadlineRow = Omit<StoryHeadline, "hasMedia"> & { hasMedia: number };

function headline(row: HeadlineRow): StoryHeadline {
    return { ...row, hasMedia: toBoolean(row.hasMedia) };
}

export function loadReadingOrder(
    sqlite: Sqlite.Database,
    userId: number,
    query: ArticleQuery,
): ReadingOrder {
    const savedOrder = query.state === "saved";
    const { sql, values, feedId } = selectArticles(userId, query);
    const orderColumns = savedOrder
        ? "library.saved_at AS sortAt"
        : `${articleDateSql} AS sortAt,
               feeds.source_id AS sourceId, feeds.folder_id AS folderId, feeds.sort_direction AS sortDirection`;
    const positions = sqlite
        .prepare(
            `SELECT articles.id, ${feedId} AS feedId, ${orderColumns} ${sql}`,
        )
        .all(values) as Array<{
        id: number;
        sortAt: string | null;
        feedId: number | null;
        sourceId: number;
        folderId: number | null;
        sortDirection: Feed["sortDirection"];
    }>;
    const defaults = sqlite
        .prepare(
            `SELECT ordering, sort_direction AS sortDirection, group_related_articles AS groupRelatedArticles
                 FROM settings WHERE user_id = ?`,
        )
        .get(userId) as Pick<AppSettings, "ordering" | "sortDirection"> & {
        groupRelatedArticles: number;
    };
    const folders = sqlite
        .prepare(
            "SELECT id, parent_id AS parentId, ordering, sort_direction AS sortDirection FROM folders WHERE user_id = ?",
        )
        .all(userId) as FolderOrder[];
    const { orderFeed, direction } = articleOrdering(defaults, folders, query);
    const posts = recentSourcePosts(sqlite, now());
    const entries = positions.map(
        ({ id, feedId, sortAt, sourceId, folderId, sortDirection }) => ({
            id,
            feedId,
            sortAt:
                sortAt === null ? Number.MIN_SAFE_INTEGER : Date.parse(sortAt),
            order:
                savedOrder || feedId === null
                    ? savedStream
                    : orderFeed({ id: feedId, folderId, sortDirection }, () =>
                          averagePostingGap(posts(sourceId).map(Date.parse)),
                      ),
        }),
    );
    return {
        entries,
        direction,
        groupRelatedArticles: toBoolean(defaults.groupRelatedArticles),
        loadHeadlines: (ids) =>
            sqlite
                .prepare<
                    [string],
                    HeadlineRow
                >(`SELECT ${headlineColumns} FROM articles
                        WHERE articles.id IN (SELECT value FROM json_each(?))`)
                .all(JSON.stringify(ids))
                .map(headline),
        recentReads: () => {
            const time = Date.now();
            const since = new Date(time - 3 * 86_400_000).toISOString();
            const history = selectArticles(userId, { state: "read" });
            return {
                now: time,
                read: sqlite
                    .prepare<
                        [typeof history.values & { since: string }],
                        HeadlineRow
                    >(`SELECT ${headlineColumns} ${history.sql}
                            AND library.read_at >= @since ORDER BY library.read_at DESC, articles.id DESC LIMIT 400`)
                    .all({ ...history.values, since })
                    .map(headline),
            };
        },
    };
}
