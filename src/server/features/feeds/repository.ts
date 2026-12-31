import { randomUUID } from "node:crypto";
import type Sqlite from "better-sqlite3";
import type {
    FeedUpdateInput,
    PublishedFeedInput,
} from "../../../shared/api/inputs.js";
import type {
    Feed,
    FeedErrorKind,
    FeedPollIntervalMinutes,
    WebFeedConfig,
} from "../../../shared/types.js";
import { youtubeFeedChannelId } from "../../../shared/youtube.js";
import { accountActivityCutoff } from "../../account-activity.js";
import { publicXLinks, xSubscription } from "../../content/x-links.js";
import { now, toBoolean } from "../../sqlite.js";
import { articleCounts, type FeedCounts } from "../articles/counts.js";
import { parseArticleMedia } from "../articles/records.js";
import type { FolderRepository } from "../folders/repository.js";
import { FeedPollingPolicy } from "./polling-policy.js";
import {
    failureRetryAt,
    sourcePollInterval,
    staggeredPollAt,
    WEB_FEED_POLL_INTERVAL_MINUTES,
} from "./schedule.js";
import type {
    FeedRecord,
    ParsedArticle,
    ParsedFeed,
    RefreshCandidate,
} from "./types.js";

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
    xReplies: number;
    xRetweets: number;
    shorts: "include" | "exclude" | "sync" | null;
};

type RefreshRow = Pick<FeedRecord, "id" | "feedUrl" | "etag"> & {
    feedIds: string;
    webConfig: string | null;
};

export interface SourceSubscription {
    feedId: number;
    userId: number;
    initialized: boolean;
}

export class FeedRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly folders: FolderRepository,
        private readonly accountActivityWindowDays: number | null,
        private readonly workerId: number,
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
                feed_sources.source_kind AS sourceKind,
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
        return rows.map(({ xReplies, xRetweets, shorts, ...row }) => {
            // Two old sources can refer to the same X account. Keep both
            // histories even if only one can own the canonical source URL.
            const timeline =
                row.sourceKind === "published"
                    ? xSubscription(row.feedUrl)
                    : null;
            return {
                ...row,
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
                ...(counts.get(row.id) ?? { unreadCount: 0, totalCount: 0 }),
            };
        });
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
        this.folders.assertFolderExists(userId, input.folderId);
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
        this.folders.assertFolderExists(userId, input.folderId);
        const feedUrl = input.feedUrl ?? existing.feedUrl;
        const oldSourceId = this.sourceIdForFeed(id);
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

    sourceIdForFeed(feedId: number): number {
        const value = this.sqlite
            .prepare("SELECT source_id FROM feeds WHERE id = ?")
            .pluck()
            .get(feedId);
        return value === undefined ? 0 : Number(value);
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

    getRefreshCandidates(feedIds: number[]): RefreshCandidate[] {
        if (feedIds.length === 0) {
            return [];
        }
        const rows = this.sqlite
            .prepare<[string], RefreshRow>(
                `SELECT feed_sources.id, feed_sources.feed_url AS feedUrl,
                        source_snapshots.etag, feed_sources.web_config AS webConfig,
                        json_group_array(feeds.id) AS feedIds
                 FROM json_each(?) requested JOIN feeds ON feeds.id = requested.value
                 JOIN feed_sources ON feed_sources.id = feeds.source_id
                 LEFT JOIN source_snapshots ON source_snapshots.source_id = feed_sources.id
                 GROUP BY feed_sources.id ORDER BY min(requested.key)`,
            )
            .all(JSON.stringify(feedIds));
        return rows.map(
            ({ webConfig, feedIds, ...source }): RefreshCandidate => {
                const base = {
                    ...source,
                    feedIds: JSON.parse(feedIds) as number[],
                };
                return webConfig === null
                    ? { ...base, sourceKind: "published", webConfig: null }
                    : {
                          ...base,
                          sourceKind: "web",
                          webConfig: JSON.parse(webConfig) as WebFeedConfig,
                      };
            },
        );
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

    getDueFeedIds(at = now()): number[] {
        const activityJoin =
            this.accountActivityWindowDays === null
                ? ""
                : "JOIN users ON users.id = feeds.user_id AND users.last_active_at > ?";
        const values =
            this.accountActivityWindowDays === null
                ? [at]
                : [
                      accountActivityCutoff(at, this.accountActivityWindowDays),
                      at,
                  ];
        return (
            this.sqlite
                .prepare(
                    `SELECT MIN(feeds.id) AS id
           FROM feed_sources
           JOIN feeds ON feeds.source_id = feed_sources.id AND feeds.paused = 0
           ${activityJoin}
           WHERE feed_sources.refresh_id IS NULL
             AND (feed_sources.next_poll_at IS NULL OR feed_sources.next_poll_at <= ?)
           GROUP BY feed_sources.id
           ORDER BY COALESCE(feed_sources.next_poll_at, feed_sources.created_at)`,
                )
                .all(...values) as Array<{ id: number }>
        ).map((row) => row.id);
    }

    // A single publisher request serves every subscription. Clearing the
    // claim cancels queued work and makes a late response harmless.
    claimRefresh(sourceId: number): string | null {
        const refreshId = randomUUID();
        const result = this.sqlite
            .prepare(
                "UPDATE feed_sources SET refresh_id = ?, refresh_worker = ? WHERE id = ? AND refresh_id IS NULL",
            )
            .run(refreshId, this.workerId, sourceId);
        return result.changes ? refreshId : null;
    }

    isCurrentRefresh(sourceId: number, refreshId: string): boolean {
        return (
            this.sqlite
                .prepare(
                    "SELECT 1 FROM feed_sources WHERE id = ? AND refresh_id = ?",
                )
                .get(sourceId, refreshId) !== undefined
        );
    }

    readersForRefresh(
        sourceId: number,
        changed: ReadonlySet<number> | null,
    ): number[] {
        // A correction can affect a bookmark or an earlier delivery even
        // after its reader has stopped following this source.
        return this.sqlite
            .prepare(
                `SELECT user_id FROM feeds WHERE source_id = ?
                 UNION
                 SELECT user_id FROM library_articles
                 WHERE article_id IN (SELECT value FROM json_each(?))`,
            )
            .pluck()
            .all(
                sourceId,
                changed?.size ? JSON.stringify([...changed]) : "[]",
            ) as number[];
    }

    listDeliverableSourceSubscriptions(sourceId: number): SourceSubscription[] {
        return this.sqlite
            .prepare(
                `SELECT id AS feedId, user_id AS userId, initialized_at IS NOT NULL AS initialized
                 FROM feeds WHERE source_id = ? AND paused = 0 ORDER BY id`,
            )
            .all(sourceId) as SourceSubscription[];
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
        const oldSourceId = this.sourceIdForFeed(feedId);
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

    recordDeliveryError(feedId: number, message: string): void {
        this.sqlite
            .prepare("UPDATE feeds SET delivery_error = ? WHERE id = ?")
            .run(message, feedId);
    }

    markSubscriptionInitialized(feedId: number, initializedAt: string): void {
        this.sqlite
            .prepare(
                "UPDATE feeds SET delivery_error = NULL, initialized_at = COALESCE(initialized_at, ?) WHERE id = ?",
            )
            .run(initializedAt, feedId);
    }

    subscriptionNeedsRefresh(feedId: number): boolean {
        return (
            this.sqlite
                .prepare("SELECT initialized_at FROM feeds WHERE id = ?")
                .pluck()
                .get(feedId) === null
        );
    }

    hasSnapshot(sourceId: number): boolean {
        return (
            this.sqlite
                .prepare("SELECT 1 FROM source_snapshots WHERE source_id = ?")
                .get(sourceId) !== undefined
        );
    }

    publishedSnapshot(feedUrl: string): ParsedFeed | null {
        const source = this.sqlite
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
        const articles = this.sqlite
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
    }

    updateFromParsedFeed(sourceId: number, parsed: ParsedFeed): void {
        const timestamp = now();
        if (parsed.siteUrl) {
            this.sqlite
                .prepare(
                    "UPDATE feeds SET site_url = NULL WHERE source_id = ? AND site_url IS NOT NULL",
                )
                .run(sourceId);
        }
        this.sqlite
            .prepare(
                `UPDATE feeds
         SET title = ?, updated_at = ?
         WHERE source_id = ?
           AND title = (SELECT feed_url FROM feed_sources WHERE id = ?)`,
            )
            .run(parsed.title, timestamp, sourceId, sourceId);
        this.sqlite
            .prepare(
                `UPDATE feed_sources
         SET title = ?, site_url = COALESCE(?, site_url),
             updated_at = ?, publisher_hints = ?
         WHERE id = ?`,
            )
            .run(
                parsed.title,
                parsed.siteUrl,
                timestamp,
                JSON.stringify({
                    ttl: parsed.ttl,
                    skipHours: parsed.skipHours,
                    skipDays: parsed.skipDays,
                }),
                sourceId,
            );
    }

    completeSuccessfulRefresh(
        sourceId: number,
        input: {
            httpStatus: number;
            etag: string | null;
            scheduled: boolean;
            webMatchCount?: number;
        },
    ): void {
        const completedAt = now();
        const previous = this.sqlite
            .prepare(
                "SELECT poll_interval_minutes AS interval, " +
                    "last_success_at AS success FROM feed_sources WHERE id = ?",
            )
            .get(sourceId) as {
            interval: FeedPollIntervalMinutes;
            success: string | null;
        };
        const currentInterval = previous.interval;
        const pollIntervalMinutes = input.scheduled
            ? sourcePollInterval(
                  this.sqlite,
                  sourceId,
                  currentInterval,
                  completedAt,
              )
            : currentInterval;
        const completed = Date.parse(completedAt);
        const polling = new FeedPollingPolicy(this.sqlite);
        polling.finishAttempt(sourceId, completed);
        // Align once on initialization/interval changes; subsequent checks
        // advance along the same grid.
        const after =
            previous.success === null || currentInterval !== pollIntervalMinutes
                ? completed + pollIntervalMinutes * 60_000
                : completed;
        const nextPollAt = new Date(
            polling.nextPollAt(
                sourceId,
                staggeredPollAt(sourceId, pollIntervalMinutes, after),
            ),
        ).toISOString();
        this.sqlite
            .prepare(
                `UPDATE feed_sources
         SET refresh_id = NULL, refresh_worker = NULL, last_success_at = ?,
             last_attempt_at = COALESCE(last_attempt_at, ?),
             last_http_status = ?, last_error_kind = NULL, last_error = NULL,
             poll_interval_minutes = ?, next_poll_at = ?,
             last_match_count = COALESCE(?, last_match_count) WHERE id = ?`,
            )
            .run(
                completedAt,
                completedAt,
                input.httpStatus,
                pollIntervalMinutes,
                nextPollAt,
                input.webMatchCount ?? null,
                sourceId,
            );
        if (input.httpStatus === 304 && input.etag !== null) {
            this.sqlite
                .prepare(
                    "UPDATE source_snapshots SET etag = ? WHERE source_id = ?",
                )
                .run(input.etag, sourceId);
        }
    }

    markFeedFailure(
        sourceId: number,
        input: {
            httpStatus: number | null;
            error: string;
            errorKind: FeedErrorKind;
            refreshId?: string;
        },
    ): void {
        this.sqlite.transaction(() => {
            if (
                input.refreshId !== undefined &&
                !this.isCurrentRefresh(sourceId, input.refreshId)
            ) {
                return;
            }
            const completed = Date.now();
            const source = this.sqlite
                .prepare(
                    `SELECT poll_interval_minutes AS interval,
             COALESCE(last_success_at, created_at) AS outageStartedAt
           FROM feed_sources WHERE id = ?`,
                )
                .get(sourceId) as {
                interval: FeedPollIntervalMinutes;
                outageStartedAt: string;
            };
            const polling = new FeedPollingPolicy(this.sqlite);
            polling.finishAttempt(sourceId, completed);
            const nextPollAt = new Date(
                polling.nextPollAt(
                    sourceId,
                    failureRetryAt(
                        source.interval,
                        Date.parse(source.outageStartedAt),
                        completed,
                    ),
                ),
            ).toISOString();
            this.sqlite
                .prepare(
                    `UPDATE feed_sources
           SET refresh_id = NULL, refresh_worker = NULL, last_http_status = ?, last_error_kind = ?,
               last_error = ?, next_poll_at = ?,
               last_match_count = CASE WHEN ? = 'selection_broken' THEN 0 ELSE last_match_count END
           WHERE id = ?`,
                )
                .run(
                    input.httpStatus,
                    input.errorKind,
                    input.error,
                    nextPollAt,
                    input.errorKind,
                    sourceId,
                );
        })();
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
