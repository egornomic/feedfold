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
import { selectArticles } from "./selection.js";

const headlineColumns = `articles.id, articles.title, articles.url,
    articles.source_id AS sourceId, articles.sort_at_ms AS time,
    CASE WHEN articles.published_at IS NOT NULL THEN articles.x_post_kind END AS xPostKind,
    articles.x_quoted_id AS xQuotedId, articles.x_thread_id AS xThreadId,
    articles.media_json IS NOT NULL AS hasMedia`;

type HeadlineRow = Omit<StoryHeadline, "hasMedia"> & { hasMedia: number };
type Subscription = Pick<Feed, "id" | "folderId" | "sortDirection"> & {
    sourceId: number;
};

function headline(row: HeadlineRow): StoryHeadline {
    return { ...row, hasMedia: toBoolean(row.hasMedia) };
}

export function loadReadingOrder(
    sqlite: Sqlite.Database,
    userId: number,
    query: ArticleQuery,
): ReadingOrder {
    const defaults = sqlite
        .prepare(
            `SELECT ordering, sort_direction AS sortDirection, group_related_articles AS groupRelatedArticles,
                    EXISTS (SELECT 1 FROM rules WHERE user_id = settings.user_id
                            AND enabled = 1 AND action IN ('hide', 'keep')) AS hasVisibilityRules
               FROM settings WHERE user_id = ?`,
        )
        .get(userId) as Pick<AppSettings, "ordering" | "sortDirection"> & {
        groupRelatedArticles: number;
        hasVisibilityRules: number;
    };
    const hasVisibilityRules = toBoolean(defaults.hasVisibilityRules);
    const savedOrder = query.state === "saved";
    const { sql, values, feedId } = selectArticles(userId, query, {
        hasVisibilityRules,
    });
    const date = savedOrder
        ? "round(unixepoch(library.saved_at, 'subsec') * 1000)"
        : "articles.sort_at_ms";
    const positions = sqlite
        .prepare(
            `SELECT articles.id, ${feedId} AS feedId, ${date} AS sortAt ${sql}`,
        )
        .all(values) as Array<{
        id: number;
        sortAt: number | null;
        feedId: number | null;
    }>;
    // Load preferences once per subscription instead of once per article.
    const feeds = new Map<number, Subscription>();
    if (!savedOrder && positions.length) {
        const scope = query.feedId === undefined ? "" : "AND id = @feedId";
        const subscriptions = sqlite
            .prepare<[typeof values], Subscription>(
                `SELECT id, source_id AS sourceId, folder_id AS folderId, sort_direction AS sortDirection
                   FROM feeds WHERE user_id = @userId ${scope}`,
            )
            .all(values);
        for (const feed of subscriptions) {
            feeds.set(feed.id, feed);
        }
    }
    const folders = sqlite
        .prepare(
            "SELECT id, parent_id AS parentId, ordering, sort_direction AS sortDirection FROM folders WHERE user_id = ?",
        )
        .all(userId) as FolderOrder[];
    const { orderFeed, direction } = articleOrdering(defaults, folders, query);
    const posts = recentSourcePosts(sqlite, now());
    const entries = positions.map(({ id, feedId, sortAt }) => {
        const feed = feedId === null ? undefined : feeds.get(feedId);
        return {
            id,
            feedId,
            sortAt: sortAt ?? Number.MIN_SAFE_INTEGER,
            order: feed
                ? orderFeed(feed, () => averagePostingGap(posts(feed.sourceId)))
                : savedStream,
        };
    });
    const titles = sqlite.prepare<[string], HeadlineRow>(
        `SELECT ${headlineColumns} FROM articles WHERE articles.id IN (SELECT value FROM json_each(?))`,
    );
    return {
        entries,
        direction,
        groupRelatedArticles: toBoolean(defaults.groupRelatedArticles),
        loadHeadlines: (ids) => {
            const incoming = new Map<number, StoryHeadline>();
            for (const row of titles.all(JSON.stringify(ids))) {
                incoming.set(row.id, headline(row));
            }
            return incoming;
        },
        recentReads: () => {
            const time = Date.now();
            const since = new Date(time - 3 * 86_400_000).toISOString();
            const history = selectArticles(
                userId,
                { state: "read" },
                { hasVisibilityRules },
            );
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
