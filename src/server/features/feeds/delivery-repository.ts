import type Sqlite from "better-sqlite3";
import { INITIAL_ARTICLE_LIMIT } from "../../../shared/feed-preview.js";
import type { FeedSourceKind } from "../../../shared/types.js";
import type { XPostKind } from "../../../shared/x.js";
import { now } from "../../sqlite.js";

export interface SourceSubscription {
    feedId: number;
    userId: number;
    initialized: boolean;
}

const currentEntries = `FROM source_entries entry
    JOIN articles ON articles.id = entry.article_id
    JOIN feeds ON feeds.source_id = entry.source_id AND feeds.id = @feedId`;

const matchesSubscription = `(articles.x_post_kind IS NOT 'reply' OR feeds.x_replies)
    AND (articles.x_post_kind IS NOT 'repost' OR feeds.x_retweets)
    AND (feeds.youtube_shorts IS NOT 'exclude' OR articles.media_json ->> 'type' IS NOT 'short')`;

// A fixed cutoff keeps posts published during an outage.
const eligiblePost = `(feeds.initialized_at IS NULL OR articles.published_at IS NULL
        OR COALESCE(articles.x_repost_sort_at, articles.published_at) >=
            strftime('%Y-%m-%dT%H:%M:%fZ', feeds.initialized_at, '-14 days'))
    AND NOT EXISTS (SELECT 1 FROM ignored_feed_articles
                    WHERE feed_id = feeds.id AND external_id = articles.external_id)`;

// Include skipped parts of a verified thread when a post is still unread
// or arrives in this refresh. Keep finished threads and duplicates out.
const unfinishedThread = `articles.x_thread_id IS NOT NULL AND articles.x_thread_id IN (
        SELECT articles.x_thread_id ${currentEntries}
        LEFT JOIN feed_articles ON feed_articles.feed_id = @feedId AND feed_articles.article_id = entry.article_id
        LEFT JOIN library_articles library ON library.user_id = feeds.user_id AND library.article_id = feed_articles.article_id
        WHERE articles.x_thread_id IS NOT NULL AND
            (library.is_read = 0 OR (library.article_id IS NULL AND ${eligiblePost})))
    AND NOT EXISTS (SELECT 1 FROM articles other
        JOIN library_articles library ON library.article_id = other.id AND library.user_id = feeds.user_id
        WHERE other.url = articles.url AND other.id <> articles.id)`;

const eligibleEntries = `WHERE ${matchesSubscription} AND ((${eligiblePost}) OR (${unfinishedThread}))`;

export class FeedDeliveryRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    activeSubscriptions(sourceId: number): SourceSubscription[] {
        return this.sqlite
            .prepare<[number], SourceSubscription>(
                `SELECT id AS feedId, user_id AS userId, initialized_at IS NOT NULL AS initialized
                 FROM feeds WHERE source_id = ? AND paused = 0 ORDER BY id`,
            )
            .all(sourceId);
    }

    recordDeliveryError(feedId: number, message: string): void {
        this.sqlite
            .prepare("UPDATE feeds SET delivery_error = ? WHERE id = ?")
            .run(message, feedId);
    }

    markInitialized(feedId: number): void {
        this.sqlite
            .prepare(
                "UPDATE feeds SET delivery_error = NULL, initialized_at = COALESCE(initialized_at, ?) WHERE id = ?",
            )
            .run(now(), feedId);
    }

    initialArticleIds(feedId: number): number[] {
        const entries = this.sqlite
            .prepare<
                { feedId: number; limit: number },
                {
                    id: number;
                    kind: XPostKind | null;
                    thread: string | null;
                }
            >(`
            SELECT articles.id, articles.x_post_kind AS kind, articles.x_thread_id AS thread
            ${currentEntries} ${eligibleEntries}
              AND (entry.position < @limit OR articles.x_post_kind IS NOT NULL OR feeds.youtube_shorts = 'exclude')
            ORDER BY entry.position`)
            .all({ feedId, limit: INITIAL_ARTICLE_LIMIT });

        // Never permanently skip the beginning of a selected thread. If the
        // status page was unavailable, keep the RSS chain back to the first
        // original, even when the author paused for hours between replies.
        const initial = [];
        const threads = new Set<string>();
        let needsParent = false;
        for (const { id, kind, thread } of entries) {
            const own = kind === "post" || kind === "self-reply";
            if (
                initial.length >= INITIAL_ARTICLE_LIMIT &&
                !(thread && threads.has(thread)) &&
                !(needsParent && own)
            ) {
                continue;
            }
            initial.push(id);
            if (thread) {
                threads.add(thread);
            }
            if (own) {
                needsParent = !thread && kind === "self-reply";
            }
        }
        return initial;
    }

    // Existing library items need only a subscription link. They consume no
    // extra storage and stay available even when delivery of new items fails.
    linkExisting(
        { userId, feedId }: SourceSubscription,
        initialIds?: number[],
    ): number[] {
        return this.sqlite
            .prepare<
                {
                    userId: number;
                    feedId: number;
                    initial: string | null;
                    deliveredAt: string;
                },
                number
            >(
                `INSERT INTO feed_articles (user_id,feed_id,article_id,delivered_at)
             SELECT @userId, @feedId, entry.article_id, @deliveredAt
             ${currentEntries}
             JOIN feed_sources ON feed_sources.id = entry.source_id
             JOIN library_articles library ON library.article_id = entry.article_id AND library.user_id = @userId
             ${eligibleEntries}
               AND (@initial IS NULL OR entry.article_id IN (SELECT value FROM json_each(@initial)))
               -- A repaired selection can revisit a saved link already delivered
               -- under a different article ID. Keep the existing delivery.
               AND (feed_sources.source_kind <> 'web' OR NOT EXISTS (
                   SELECT 1 FROM articles previous
                   CROSS JOIN feed_articles ON feed_articles.article_id = previous.id
                   WHERE previous.url = articles.url AND feed_articles.feed_id = @feedId
               ))
             ON CONFLICT DO NOTHING RETURNING article_id`,
            )
            .pluck()
            .all({
                userId,
                feedId,
                initial: initialIds ? JSON.stringify(initialIds) : null,
                deliveredAt: now(),
            });
    }

    deliverNew(
        { userId, feedId }: SourceSubscription,
        sourceId: number,
        initialIds?: number[],
    ): number[] {
        const added: number[] = [];
        if (initialIds) {
            this.sqlite
                .prepare(
                    `INSERT OR IGNORE INTO ignored_feed_articles (feed_id, external_id)
                 SELECT @feedId, articles.external_id
                 ${currentEntries} WHERE ${matchesSubscription}
                   AND entry.article_id NOT IN (SELECT value FROM json_each(@initial))`,
                )
                .run({ feedId, initial: JSON.stringify(initialIds) });
        }
        const candidates = this.sqlite
            .prepare<
                { feedId: number },
                {
                    id: number;
                    externalId: string;
                    url: string | null;
                    title: string;
                }
            >(
                `SELECT articles.id, articles.external_id AS externalId, articles.url, articles.title
             ${currentEntries}
             ${eligibleEntries}
               AND NOT EXISTS (SELECT 1 FROM feed_articles
                   WHERE feed_id = @feedId AND article_id = articles.id)
             ORDER BY entry.position`,
            )
            .all({ feedId });
        if (candidates.length === 0) {
            return added;
        }
        const { sourceKind, windowDays } = this.sqlite
            .prepare(
                `SELECT feed_sources.source_kind AS sourceKind,
                    settings.duplicate_article_window_days AS windowDays
                 FROM feed_sources, settings WHERE feed_sources.id = ? AND settings.user_id = ?`,
            )
            .get(sourceId, userId) as {
            sourceKind: FeedSourceKind;
            windowDays: number;
        };
        const duplicateCutoff = new Date(
            Date.now() - windowDays * 24 * 60 * 60 * 1_000,
        ).toISOString();
        // Search matching URLs and titles first. Walking every delivery for
        // each candidate makes a large initial import quadratic.
        const titleMatch =
            sourceKind === "web"
                ? ""
                : "OR (articles.title <> '' AND articles.title = @title)";
        // A web selection uses the link as the item ID. A repair can match
        // a link that this feed already delivered through a shared source.
        const sameWebFeed =
            sourceKind === "web" ? "OR feed_articles.feed_id = @feedId" : "";
        const duplicate = this.sqlite.prepare(
            `SELECT 1 FROM articles
             CROSS JOIN feed_articles ON feed_articles.article_id = articles.id
             WHERE (articles.url = @url ${titleMatch})
               AND feed_articles.user_id = @userId AND (feed_articles.delivered_at >= @cutoff ${sameWebFeed})
             LIMIT 1`,
        );
        const addArticle = this.sqlite.prepare(
            "INSERT INTO library_articles (user_id, article_id) VALUES (?, ?)",
        );
        const ignore = this.sqlite.prepare(
            "INSERT INTO ignored_feed_articles (feed_id, external_id) VALUES (?, ?)",
        );
        const link = this.sqlite.prepare(
            "INSERT INTO feed_articles (user_id, feed_id, article_id, delivered_at) VALUES (?, ?, ?, ?)",
        );
        const deliveredAt = now();
        for (const row of candidates) {
            if (
                duplicate.get({
                    userId,
                    feedId,
                    cutoff: duplicateCutoff,
                    url: row.url,
                    title: row.title,
                })
            ) {
                // The window applies to new entries. Its expiry must not
                // release a duplicate we already skipped for this reader.
                ignore.run(feedId, row.externalId);
                continue;
            }
            addArticle.run(userId, row.id);
            link.run(userId, feedId, row.id, deliveredAt);
            added.push(row.id);
        }
        return added;
    }
}
