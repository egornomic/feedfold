import type Sqlite from "better-sqlite3";
import type {
    FeedUpdateInput,
    PublishedFeedInput,
} from "../../../shared/api/inputs.js";
import type { Feed, WebFeedConfig } from "../../../shared/types.js";
import { youtubeFeedChannelId } from "../../../shared/youtube.js";
import { publicXLinks, xSubscription } from "../../content/x-links.js";
import { now, toBoolean } from "../../sqlite.js";
import { articleCounts, type FeedCounts } from "../articles/counts.js";
import { WEB_FEED_POLL_INTERVAL_MINUTES } from "./schedule.js";
import type { FeedSourceRepository } from "./source-repository.js";
import type { ParsedFeed } from "./types.js";
import { webSelectionId } from "./web/selection.js";

export type NewSubscription = PublishedFeedInput & {
    importedFrom?: "opml" | "youtube";
};

export interface WebSubscription {
    title: string;
    folderId: number | null;
    config: WebFeedConfig;
    parsed: ParsedFeed;
}

function youtubeShorts(
    feedUrl: string,
    input: Pick<NewSubscription, "includeShorts" | "importedFrom">,
) {
    if (input.importedFrom === "opml" || !youtubeFeedChannelId(feedUrl)) {
        return null;
    }
    if (input.importedFrom === "youtube") {
        return "sync";
    }
    return input.includeShorts ? "include" : "exclude";
}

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

export class FeedRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly sources: FeedSourceRepository,
    ) {}

    listFeeds(userId: number, counts?: FeedCounts): Feed[] {
        return this.selectFeeds(userId, undefined, counts);
    }

    publishedSubscriptions(userId: number) {
        return this.sqlite
            .prepare<[number], { id: number; feedUrl: string }>(
                "SELECT feeds.id, feed_sources.feed_url AS feedUrl FROM feeds " +
                    "JOIN feed_sources ON feed_sources.id = feeds.source_id " +
                    "WHERE feeds.user_id = ? AND feed_sources.source_kind = 'published' ORDER BY feeds.id DESC",
            )
            .all(userId);
    }

    countFeeds(userId: number, sourceKind?: Feed["sourceKind"]): number {
        return Number(
            this.sqlite
                .prepare(
                    `SELECT COUNT(*) FROM feeds
           JOIN feed_sources ON feed_sources.id = feeds.source_id
           WHERE feeds.user_id = ?
               ${sourceKind === undefined ? "" : "AND feed_sources.source_kind = ?"}`,
                )
                .pluck()
                .get(
                    ...(sourceKind === undefined
                        ? [userId]
                        : [userId, sourceKind]),
                ),
        );
    }

    private selectFeeds(
        userId: number,
        feedId?: number,
        counts: FeedCounts = articleCounts(this.sqlite, userId, feedId).feeds,
    ): Feed[] {
        const feedIdClause = feedId === undefined ? "" : "AND feeds.id = ?";
        const rows = this.sqlite
            .prepare<number[], FeedRow>(
                `SELECT feeds.id, feeds.folder_id AS folderId, feeds.title,
                feeds.sort_direction AS sortDirection, feeds.delivery_error AS deliveryError,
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
                        ? xSubscription(row.feedUrl)
                        : null;
                return {
                    ...row,
                    ...(webConfig && {
                        webSelectionId: webSelectionId(webConfig),
                    }),
                    feedUrl: timeline?.feedUrl ?? publicXLinks(row.feedUrl),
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
    }

    getFeed(userId: number, id: number): Feed | null {
        return this.selectFeeds(userId, id)[0] ?? null;
    }

    private publishedSource(feedUrl: string, userId: number) {
        const timestamp = now();
        this.sqlite
            .prepare(
                `INSERT OR IGNORE INTO feed_sources (
           feed_url, source_kind, title, poll_interval_minutes,
           next_poll_at, created_at, updated_at
         ) VALUES (?, 'published', ?,
                   (SELECT poll_interval_minutes FROM settings WHERE user_id = ?), ?, ?, ?)`,
            )
            .run(feedUrl, feedUrl, userId, timestamp, timestamp, timestamp);
        return this.sqlite
            .prepare(
                `SELECT id, CASE WHEN source_snapshots.source_id IS NULL THEN feed_url ELSE title END AS title
                 FROM feed_sources LEFT JOIN source_snapshots ON source_snapshots.source_id = feed_sources.id
                 WHERE source_kind = 'published' AND feed_url = ?`,
            )
            .get(feedUrl) as { id: number; title: string };
    }

    createFeed(
        userId: number,
        input: NewSubscription,
    ): { id: number; sourceId: number } {
        const timestamp = now();
        const { feedUrl } = input;
        const source = this.publishedSource(feedUrl, userId);
        const result = this.sqlite
            .prepare(
                `INSERT INTO feeds (
           user_id, source_id, folder_id, title, site_url, paused, created_at, updated_at,
           x_replies, x_retweets, youtube_shorts
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                userId,
                source.id,
                input.folderId ?? null,
                publicXLinks(input.title?.trim() || source.title),
                publicXLinks(input.siteUrl ?? null),
                input.paused ? 1 : 0,
                timestamp,
                timestamp,
                input.xPosts?.includeReplies ? 1 : 0,
                input.xPosts?.includeRetweets ? 1 : 0,
                youtubeShorts(feedUrl, input),
            );
        return { id: Number(result.lastInsertRowid), sourceId: source.id };
    }

    isSyncedChannel(userId: number, feedId: number): boolean {
        return (
            this.sqlite
                .prepare(
                    "SELECT 1 FROM youtube_feeds WHERE user_id = ? AND feed_id = ?",
                )
                .get(userId, feedId) !== undefined
        );
    }

    updateFeed(
        userId: number,
        existing: Feed,
        input: FeedUpdateInput,
    ): number | null {
        const { id } = existing;
        const feedUrl = input.feedUrl ?? existing.feedUrl;
        const oldSourceId = this.sources.sourceIdForFeed(id);
        const newSource =
            existing.sourceKind === "published" && feedUrl !== existing.feedUrl
                ? this.publishedSource(feedUrl, userId)
                : null;
        const sourceId = newSource?.id ?? oldSourceId;
        const title =
            input.title ??
            (newSource && existing.title === existing.feedUrl
                ? newSource.title
                : existing.title);
        const paused = input.paused ?? existing.paused;
        const sourceChanged = sourceId !== oldSourceId;
        const xPosts =
            input.xPosts ?? (sourceChanged ? undefined : existing.xPosts);
        // Enabling a category must not deliver the old posts we already saw
        // while it was off. Read and saved articles keep their existing links.
        const enableReplies =
            input.xPosts?.includeReplies &&
            existing.xPosts?.includeReplies === false;
        const enableRetweets =
            input.xPosts?.includeRetweets &&
            existing.xPosts?.includeRetweets === false;
        const enableShorts =
            input.includeShorts && existing.includeShorts === false;
        if (
            !sourceChanged &&
            (enableReplies || enableRetweets || enableShorts)
        ) {
            this.sqlite
                .prepare(`INSERT OR IGNORE INTO ignored_feed_articles (feed_id, external_id)
                    SELECT ?, external_id FROM articles
                    WHERE source_id = ? AND (x_post_kind IN (?, ?)
                        OR (? AND media_json ->> 'type' = 'short'))`)
                .run(
                    id,
                    sourceId,
                    enableReplies ? "reply" : null,
                    enableRetweets ? "repost" : null,
                    enableShorts ? 1 : 0,
                );
        }
        this.sqlite
            .prepare(
                `UPDATE feeds
         SET source_id = ?, title = ?, folder_id = ?, paused = ?,
             sort_direction = ?, x_replies = ?, x_retweets = ?,
             youtube_shorts = CASE WHEN ? THEN ? ELSE youtube_shorts END,
             updated_at = ?
         WHERE id = ? AND user_id = ?`,
            )
            .run(
                sourceId,
                publicXLinks(title),
                input.folderId === undefined
                    ? existing.folderId
                    : input.folderId,
                paused ? 1 : 0,
                input.sortDirection === undefined
                    ? existing.sortDirection
                    : input.sortDirection,
                xPosts?.includeReplies ? 1 : 0,
                xPosts?.includeRetweets ? 1 : 0,
                Number(sourceChanged || input.includeShorts !== undefined),
                existing.sourceKind === "published"
                    ? youtubeShorts(feedUrl, input)
                    : null,
                now(),
                id,
                userId,
            );
        if (input.siteUrl !== undefined || sourceChanged) {
            this.sqlite
                .prepare("UPDATE feeds SET site_url = ? WHERE id = ?")
                .run(publicXLinks(input.siteUrl ?? null), id);
        }
        if (sourceChanged) {
            this.resetSubscription(id);
        }
        if (!paused && (sourceChanged || existing.paused)) {
            this.sqlite
                .prepare(
                    "UPDATE feed_sources SET next_poll_at = ? WHERE id = ?",
                )
                .run(now(), sourceId);
            return sourceId;
        }
        return null;
    }

    deleteFeed(userId: number, id: number): boolean {
        return (
            this.sqlite
                .prepare("DELETE FROM feeds WHERE id = ? AND user_id = ?")
                .run(id, userId).changes > 0
        );
    }

    private resetSubscription(feedId: number): void {
        // Publisher identifiers only have meaning within their source.
        this.sqlite
            .prepare("DELETE FROM ignored_feed_articles WHERE feed_id = ?")
            .run(feedId);
        this.sqlite
            .prepare(
                "UPDATE feeds SET delivery_error = NULL, initialized_at = NULL WHERE id = ?",
            )
            .run(feedId);
    }

    getWebFeedConfig(userId: number, feedId: number): WebFeedConfig | null {
        const config = this.sqlite
            .prepare<[number, number], string>(
                `SELECT feed_sources.web_config
         FROM feeds
         JOIN feed_sources ON feed_sources.id = feeds.source_id
         WHERE feeds.id = ? AND feeds.user_id = ? AND feed_sources.source_kind = 'web'`,
            )
            .pluck()
            .get(feedId, userId);
        return config ? (JSON.parse(config) as WebFeedConfig) : null;
    }

    getUserRefreshFeeds(userId: number, requestedIds?: number[]) {
        const selection = requestedIds
            ? "id IN (SELECT value FROM json_each(?))"
            : "paused = 0";
        return this.sqlite
            .prepare<[number, string?], { id: number; paused: number }>(
                `SELECT id, paused FROM feeds WHERE user_id = ? AND ${selection}`,
            )
            .all(
                userId,
                ...(requestedIds ? [JSON.stringify(requestedIds)] : []),
            );
    }

    createWebFeedRecord(
        userId: number,
        input: WebSubscription,
    ): { id: number; sourceId: number } {
        const timestamp = now();
        const sourceId = this.ensureWebFeedSource(
            userId,
            input.config,
            input.parsed,
        );
        const result = this.sqlite
            .prepare(
                `INSERT INTO feeds (
           user_id, source_id, folder_id, title, paused, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
            )
            .run(
                userId,
                sourceId,
                input.folderId,
                input.title.trim() ||
                    input.parsed.title.trim() ||
                    input.config.pageUrl,
                timestamp,
                timestamp,
            );
        return { id: Number(result.lastInsertRowid), sourceId };
    }

    private ensureWebFeedSource(
        userId: number,
        config: WebFeedConfig,
        parsed: ParsedFeed,
        feedId: number | null = null,
    ): number {
        const { pageUrl } = config;
        const configJson = JSON.stringify(config);
        // Removing the old match threshold could leave two histories for the
        // same selection. Prefer this reader's subscription before sharing another.
        const existing = this.sqlite
            .prepare<[number, string, string, number | null], number>(
                `SELECT feed_sources.id FROM feed_sources
                 LEFT JOIN feeds ON feeds.source_id = feed_sources.id AND feeds.user_id = ?
                 WHERE source_kind = 'web' AND feed_url = ? AND web_config = ?
                 ORDER BY feeds.id = ? DESC, feeds.id IS NULL, feed_sources.id LIMIT 1`,
            )
            .pluck()
            .get(userId, pageUrl, configJson, feedId);
        if (existing !== undefined) {
            return existing;
        }
        const timestamp = now();
        const result = this.sqlite
            .prepare(
                `INSERT INTO feed_sources (
           feed_url, site_url, source_kind, web_config, last_match_count, title,
           poll_interval_minutes, next_poll_at, created_at, updated_at
         ) VALUES (?, ?, 'web', ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                pageUrl,
                parsed.siteUrl ?? pageUrl,
                configJson,
                parsed.articles.length,
                parsed.title.trim() || pageUrl,
                WEB_FEED_POLL_INTERVAL_MINUTES,
                timestamp,
                timestamp,
                timestamp,
            );
        return Number(result.lastInsertRowid);
    }

    updateWebFeedSelectionRecord(
        userId: number,
        feedId: number,
        config: WebFeedConfig,
        parsed: ParsedFeed,
    ): number {
        const oldSourceId = this.sources.sourceIdForFeed(feedId);
        const newSourceId = this.ensureWebFeedSource(
            userId,
            config,
            parsed,
            feedId,
        );
        this.sqlite
            .prepare(
                "UPDATE feeds SET source_id = ?, site_url = NULL, initialized_at = NULL, " +
                    "updated_at = ? WHERE id = ?",
            )
            .run(newSourceId, now(), feedId);
        if (oldSourceId !== newSourceId) {
            this.resetSubscription(feedId);
            // Keep stable web links, including their downloaded text and
            // bookmarks. Only the sole reader can move an item to a new
            // selection. Shared history stays with its original publisher.
            this.sqlite
                .prepare(
                    `UPDATE articles SET source_id = @newSourceId
                 WHERE source_id = @oldSourceId
                   AND NOT EXISTS (SELECT 1 FROM feeds WHERE source_id = @oldSourceId)
                   AND external_id IN (SELECT value FROM json_each(@keys))
                   AND id IN (SELECT article_id FROM feed_articles WHERE feed_id = @feedId)
                   AND NOT EXISTS (SELECT 1 FROM library_articles
                       WHERE article_id = articles.id AND user_id <> (SELECT user_id FROM feeds WHERE id = @feedId))
                   AND NOT EXISTS (SELECT 1 FROM articles current
                       WHERE current.source_id = @newSourceId AND current.external_id = articles.external_id)`,
                )
                .run({
                    oldSourceId,
                    newSourceId,
                    feedId,
                    keys: JSON.stringify(
                        parsed.articles.map((item) => item.externalId),
                    ),
                });
        }
        return newSourceId;
    }

    listOpmlFeeds(userId: number): Array<{
        title: string;
        feedUrl: string;
        siteUrl: string | null;
        folderId: number | null;
    }> {
        return this.sqlite
            .prepare(
                `SELECT feeds.title, feed_sources.feed_url AS feedUrl,
                COALESCE(feeds.site_url, feed_sources.site_url) AS siteUrl, feeds.folder_id AS folderId
         FROM feeds JOIN feed_sources ON feed_sources.id = feeds.source_id
         WHERE feeds.user_id = ? AND feed_sources.source_kind = 'published'
         ORDER BY feeds.title COLLATE NOCASE`,
            )
            .all(userId) as Array<{
            title: string;
            feedUrl: string;
            siteUrl: string | null;
            folderId: number | null;
        }>;
    }
}
