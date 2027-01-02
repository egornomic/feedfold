import type Sqlite from "better-sqlite3";
import type { Feed } from "../../../shared/types.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import { requireResource } from "../../errors.js";
import { parseArticleMedia } from "../../queries/article-fields.js";
import { type FeedCounts, feedCounts } from "../../queries/counts.js";
import { toBoolean } from "../../sqlite.js";
import type { ParsedArticle, ParsedFeed } from "./publication.js";
import { webSelectionId } from "./web/selection.js";

type FeedRow = Omit<
    Feed,
    "paused" | "refreshing" | "totalCount" | "unreadCount"
> & {
    paused: number;
    refreshing: number;
    webConfig: string | null;
    xReplies: number;
    xRetweets: number;
    shorts: "include" | "exclude" | "sync" | null;
};

// One refresh or folder move can change the details and the visible
// counts together. Read both from the same committed library.
export function selectFeeds(
    sqlite: Sqlite.Database,
    userId: number,
    xMirrors: XMirrors,
    feedId?: number,
    totals?: FeedCounts,
): Feed[] {
    return sqlite.transaction(() => {
        const counts = totals ?? feedCounts(sqlite, userId, feedId);
        const feedIdClause = feedId === undefined ? "" : "AND feeds.id = ?";
        const rows = sqlite
            .prepare<number[], FeedRow>(
                `SELECT feeds.id, feeds.folder_id AS folderId, feeds.title,
                feeds.sort_direction AS sortDirection,
                COALESCE(feeds.delivery_error, CASE WHEN NOT feeds.paused
                    THEN feed_sources.delivery_error END) AS deliveryError,
                feed_sources.feed_url AS feedUrl, COALESCE(feeds.site_url, feed_sources.site_url) AS siteUrl,
                feed_sources.source_kind AS sourceKind, feed_sources.web_config AS webConfig,
                feed_sources.last_error_kind AS lastErrorKind,
                feed_sources.last_match_count AS lastMatchCount,
                feeds.created_at AS createdAt,
                feed_sources.poll_interval_minutes AS pollIntervalMinutes,
                feeds.paused, feed_sources.refresh_id IS NOT NULL AS refreshing,
                feeds.x_replies AS xReplies, feeds.x_retweets AS xRetweets, feeds.youtube_shorts AS shorts,
                (SELECT MAX(COALESCE(articles.published_at, feed_articles.delivered_at))
                   FROM feed_articles JOIN articles INDEXED BY article_stats_idx ON articles.id = feed_articles.article_id
                   WHERE feed_articles.feed_id = feeds.id) AS lastPostAt,
                feed_sources.last_attempt_at AS lastAttemptAt,
                feed_sources.last_success_at AS lastSuccessAt,
                feed_sources.last_http_status AS lastHttpStatus,
                feed_sources.last_error AS lastError,
                feed_sources.next_poll_at AS nextPollAt
         FROM feeds
         JOIN feed_sources ON feed_sources.id = feeds.source_id
         WHERE feeds.user_id = ? ${feedIdClause}
         ORDER BY feeds.title COLLATE NOCASE`,
            )
            .all(...(feedId === undefined ? [userId] : [userId, feedId]));
        return rows.map(
            ({ xReplies, xRetweets, shorts, webConfig, ...row }) => {
                // Two old sources can refer to the same X account. Keep both
                // histories even if only one can own the canonical source URL.
                const timeline =
                    row.sourceKind === "published"
                        ? xMirrors.timeline(row.feedUrl)
                        : null;
                return {
                    ...row,
                    ...(webConfig && {
                        webSelectionId: webSelectionId(webConfig),
                    }),
                    feedUrl:
                        timeline?.feedUrl ?? xMirrors.publicLinks(row.feedUrl),
                    ...((shorts === "include" || shorts === "exclude") && {
                        includeShorts: shorts === "include",
                    }),
                    ...(timeline && {
                        siteUrl: row.siteUrl ?? timeline.profileUrl,
                        xPosts: {
                            includeReplies: toBoolean(xReplies),
                            includeRetweets: toBoolean(xRetweets),
                        },
                    }),
                    paused: toBoolean(row.paused),
                    refreshing: toBoolean(row.refreshing),
                    ...(counts.get(row.id) ?? {
                        unreadCount: 0,
                        totalCount: 0,
                    }),
                };
            },
        );
    })();
}

export function publishedSnapshot(
    sqlite: Sqlite.Database,
    feedUrl: string,
): ParsedFeed | null {
    return sqlite.transaction(() => {
        const source = sqlite
            .prepare<
                [string],
                { id: number; title: string; siteUrl: string | null }
            >(
                `SELECT id, title, site_url AS siteUrl FROM feed_sources
                 JOIN source_snapshots ON source_id = feed_sources.id
                 WHERE source_kind = 'published' AND feed_url = ?`,
            )
            .get(feedUrl);
        if (!source) {
            return null;
        }
        const articles = sqlite
            .prepare<[number], ParsedArticle & { mediaJson: string | null }>(
                `SELECT external_id AS externalId, title, url, author, published_at AS publishedAt,
                    summary, image_url AS imageUrl, media_json AS mediaJson, NULL AS feedContentHtml,
                    x_post_kind AS xPostKind, x_thread_id AS xThreadId, x_repost_sort_at AS xRepostSortAt
                 FROM source_entries JOIN articles ON articles.id = source_entries.article_id
                 WHERE source_entries.source_id = ? ORDER BY source_entries.position`,
            )
            .all(source.id)
            .map(({ mediaJson, ...article }) => ({
                ...article,
                media: parseArticleMedia(mediaJson),
            }));
        return { title: source.title, siteUrl: source.siteUrl, articles };
    })();
}

export interface SourceSubscription {
    feedId: number;
    userId: number;
    sourceId: number;
    initializedAt: string | null;
}

const subscriptionQuery = `SELECT id AS feedId, user_id AS userId, source_id AS sourceId,
         initialized_at AS initializedAt FROM feeds`;

export function feedSubscription(sqlite: Sqlite.Database, feedId: number) {
    return requireResource(
        sqlite
            .prepare<[number], SourceSubscription>(
                `${subscriptionQuery} WHERE id = ?`,
            )
            .get(feedId),
        "Feed",
    );
}

export function activeSubscriptions(sqlite: Sqlite.Database, sourceId: number) {
    return sqlite
        .prepare<[number], SourceSubscription>(
            `${subscriptionQuery} WHERE source_id = ? AND paused = 0 ORDER BY id`,
        )
        .all(sourceId);
}
