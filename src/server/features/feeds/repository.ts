import type Sqlite from "better-sqlite3";
import type {
    FeedUpdateInput,
    PublishedFeedInput,
} from "../../../shared/api/inputs.js";
import type { WebFeedConfig } from "../../../shared/api/web-feeds.js";
import { WEB_FEED_POLL_INTERVAL_MINUTES } from "../../../shared/feed-options.js";
import type { OpmlFeed } from "../../../shared/opml.js";
import type { Feed } from "../../../shared/types.js";
import { applyXPostOptions } from "../../../shared/x.js";
import { resolveYouTubeFeed } from "../../../shared/youtube.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import { now } from "../../sqlite.js";
import type { ParsedFeed, WebFeedExtraction } from "./publication.js";
import type { FeedSourceRepository } from "./source-repository.js";

export type ImportSource = "opml" | "youtube";
export type NewSubscription = PublishedFeedInput & {
    importedFrom?: ImportSource;
};

export interface WebSubscription extends WebFeedExtraction {
    title: string;
    folderId: number | null;
    config: WebFeedConfig;
}

function youtubeShorts(
    feedUrl: string,
    input: Pick<NewSubscription, "includeShorts" | "importedFrom">,
) {
    if (input.importedFrom === "opml" || !resolveYouTubeFeed(feedUrl)) {
        return null;
    }
    if (input.importedFrom === "youtube") {
        return "sync";
    }
    return input.includeShorts ? "include" : "exclude";
}

export class FeedRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly sources: FeedSourceRepository,
        private readonly xMirrors: XMirrors,
    ) {}

    publishedFeedAddresses(userId: number) {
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

    createFeed(userId: number, input: NewSubscription): number {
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
                this.xMirrors.publicLinks(input.title?.trim() || source.title),
                this.xMirrors.publicLinks(input.siteUrl ?? null),
                input.paused ? 1 : 0,
                timestamp,
                timestamp,
                input.xPosts?.includeReplies ? 1 : 0,
                input.xPosts?.includeRetweets ? 1 : 0,
                youtubeShorts(feedUrl, input),
            );
        return Number(result.lastInsertRowid);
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

    private ignorePastPosts(
        existing: Feed,
        input: FeedUpdateInput,
        sourceId: number,
    ) {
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
        if (enableReplies || enableRetweets || enableShorts) {
            this.sqlite
                .prepare(`INSERT OR IGNORE INTO ignored_feed_articles (feed_id, external_id)
                    SELECT ?, external_id FROM articles
                    WHERE source_id = ? AND (x_post_kind IN (?, ?)
                        OR (? AND media_json ->> 'type' = 'short'))`)
                .run(
                    existing.id,
                    sourceId,
                    enableReplies ? "reply" : null,
                    enableRetweets ? "repost" : null,
                    enableShorts ? 1 : 0,
                );
        }
    }

    updateFeed(
        userId: number,
        existing: Feed,
        input: FeedUpdateInput,
    ): boolean {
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
        const {
            paused = existing.paused,
            folderId = existing.folderId,
            sortDirection = existing.sortDirection,
        } = input;
        const sourceChanged = sourceId !== oldSourceId;
        const xPosts = applyXPostOptions(
            sourceChanged ? undefined : existing.xPosts,
            input.xPosts,
        );
        if (!sourceChanged) {
            this.ignorePastPosts(existing, input, sourceId);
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
                this.xMirrors.publicLinks(title),
                folderId,
                Number(paused),
                sortDirection,
                Number(xPosts.includeReplies),
                Number(xPosts.includeRetweets),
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
                .run(this.xMirrors.publicLinks(input.siteUrl ?? null), id);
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
            return true;
        }
        return false;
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

    webFeedConfig(userId: number, feedId: number) {
        return this.sqlite
            .prepare<
                [number, number],
                { config: string | null }
            >(`SELECT feed_sources.web_config AS config
                FROM feeds JOIN feed_sources ON feed_sources.id = feeds.source_id
                WHERE feeds.user_id = ? AND feeds.id = ?`)
            .get(userId, feedId);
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
        const sourceId = this.ensureWebFeedSource(userId, input.config);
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
         ) VALUES (@pageUrl, @pageUrl, 'web', @configJson, 0, @pageUrl, @interval, @timestamp, @timestamp, @timestamp)`,
            )
            .run({
                pageUrl,
                configJson,
                interval: WEB_FEED_POLL_INTERVAL_MINUTES,
                timestamp,
            });
        return Number(result.lastInsertRowid);
    }

    updateWebFeedSelectionRecord(
        userId: number,
        feedId: number,
        config: WebFeedConfig,
        parsed: ParsedFeed,
    ): number {
        const oldSourceId = this.sources.sourceIdForFeed(feedId);
        const newSourceId = this.ensureWebFeedSource(userId, config, feedId);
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

    publishedFeeds(userId: number) {
        return this.sqlite
            .prepare<[number], OpmlFeed>(
                `SELECT feeds.title, feed_sources.feed_url AS feedUrl,
                    COALESCE(feeds.site_url, feed_sources.site_url) AS siteUrl, feeds.folder_id AS folderId
                 FROM feeds JOIN feed_sources ON feed_sources.id = feeds.source_id
                 WHERE feeds.user_id = ? AND feed_sources.source_kind = 'published'
                 ORDER BY feeds.title COLLATE NOCASE`,
            )
            .all(userId);
    }
}
