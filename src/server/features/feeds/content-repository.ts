import type Sqlite from "better-sqlite3";
import {
    byNewestEntry,
    INITIAL_ARTICLE_LIMIT,
} from "../../../shared/feed-preview.js";
import { POSTING_GAP_LIMIT } from "../../../shared/posting-frequency.js";
import type {
    Article,
    FeedEntryDate,
    FeedSourceKind,
} from "../../../shared/types.js";
import type { XPostKind } from "../../../shared/x.js";
import { now } from "../../sqlite.js";
import type { SourceSubscription } from "./source-repository.js";
import type { ParsedFeed } from "./types.js";
import { earlierThreadRoots } from "./x/thread-roots.js";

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

type SnapshotEntry = FeedEntryDate & { externalId: string };

type ExistingEntry = Pick<
    Article,
    | "id"
    | "title"
    | "url"
    | "author"
    | "publishedAt"
    | "summary"
    | "imageUrl"
    | "feedContentHtml"
    | "extractionStatus"
> & {
    mediaJson: string | null;
    xPostKind: XPostKind | null;
    xQuotedId: string | null;
    xThreadId: string | null;
    xRepostSortAt: string | null;
};

export class FeedContentRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    storeSnapshot(
        sourceId: number,
        parsed: ParsedFeed,
        etag: string | null,
    ): Set<number> {
        const changedArticleIds = new Set<number>();
        const idsByExternalId = new Map<string, number>();
        const retainedThreads = new Set<string>();
        const overlaps: [string, string][] = [];
        // An external ID identifies one public article within a source.
        // For repeated entries keep the last content at the first position.
        const items = new Map(
            parsed.articles.map((item) => [item.externalId, item]),
        );
        const additions = [];
        const edits = [];
        const { sourceKind, lastSuccessAt } = this.sqlite
            .prepare(
                "SELECT source_kind AS sourceKind, last_success_at AS " +
                    "lastSuccessAt FROM feed_sources WHERE id = ?",
            )
            .get(sourceId) as {
            sourceKind: FeedSourceKind;
            lastSuccessAt: string | null;
        };
        const observedAt = now();
        const findExisting = this.sqlite.prepare<
            [number, string],
            ExistingEntry
        >(
            `SELECT id, title, url, author, published_at AS publishedAt, summary,
              image_url AS imageUrl, media_json AS mediaJson,
              x_post_kind AS xPostKind, x_quoted_id AS xQuotedId, x_thread_id AS xThreadId,
              x_repost_sort_at AS xRepostSortAt,
              feed_content_html AS feedContentHtml, extraction_status AS extractionStatus
       FROM articles WHERE source_id = ? AND external_id = ?`,
        );
        const addPost = this.sqlite.prepare(
            "INSERT OR IGNORE INTO source_posts(source_id, posted_at) VALUES (?, ?)",
        );
        for (const article of items.values()) {
            const existing = findExisting.get(sourceId, article.externalId);
            if (!existing) {
                additions.push(article);
                const postedAt =
                    article.xRepostSortAt ??
                    article.publishedAt ??
                    (lastSuccessAt === null ? null : observedAt);
                if (postedAt) {
                    addPost.run(sourceId, postedAt);
                }
                continue;
            }

            const { id } = existing;
            idsByExternalId.set(article.externalId, id);
            // A later RSS-only response cannot disprove a verified thread.
            const xThreadId = article.xThreadId ?? existing.xThreadId;
            if (xThreadId !== null) {
                retainedThreads.add(xThreadId);
                if (existing.xThreadId && existing.xThreadId !== xThreadId) {
                    overlaps.push([existing.xThreadId, xThreadId]);
                }
            }
            const xPostKind =
                !article.xThreadId && existing.xThreadId
                    ? existing.xPostKind
                    : article.xPostKind;
            const publishedAt =
                sourceKind === "web" && article.publishedAt === null
                    ? existing.publishedAt
                    : article.publishedAt;
            // A web selection supplies a listing excerpt. Editing that
            // excerpt does not replace the article at the linked URL.
            const feedChanged =
                existing.feedContentHtml !== article.feedContentHtml;
            const resetExtraction =
                existing.url !== article.url ||
                (sourceKind === "published" && feedChanged) ||
                (article.media != null && existing.extractionStatus !== "feed");
            const imageUrl =
                !resetExtraction && existing.extractionStatus === "complete"
                    ? existing.imageUrl
                    : article.imageUrl;
            const revisionChanged =
                resetExtraction ||
                feedChanged ||
                existing.title !== article.title ||
                existing.author !== article.author ||
                existing.summary !== article.summary;
            if (
                revisionChanged ||
                existing.publishedAt !== publishedAt ||
                existing.xPostKind !== (xPostKind ?? null) ||
                existing.xThreadId !== xThreadId ||
                existing.xRepostSortAt !== (article.xRepostSortAt ?? null) ||
                existing.xQuotedId !== (article.xQuotedId ?? null) ||
                existing.mediaJson !==
                    (article.media ? JSON.stringify(article.media) : null) ||
                existing.imageUrl !== imageUrl
            ) {
                edits.push({
                    ...article,
                    id,
                    xPostKind,
                    xThreadId,
                    publishedAt,
                    imageUrl,
                    resetExtraction,
                    revisionChanged,
                });
                changedArticleIds.add(id);
            }
        }

        // Batch writes so the full-text index can merge a whole response
        // instead of flushing a new segment for each individual story.
        if (additions.length) {
            const inserted = this.sqlite
                .prepare(
                    `INSERT INTO articles (
                   source_id, external_id, title, url, author, published_at, discovered_at,
                   summary, image_url, media_json, feed_content_html, x_post_kind, x_quoted_id, x_thread_id,
                   x_repost_sort_at
                 )
                 SELECT @sourceId, value ->> 'externalId', value ->> 'title', value ->> 'url',
                   value ->> 'author', coalesce(value ->> 'publishedAt', @webDate), @observedAt,
                   value ->> 'summary', value ->> 'imageUrl', value ->> 'media',
                   value ->> 'feedContentHtml', value ->> 'xPostKind', value ->> 'xQuotedId', value ->> 'xThreadId',
                   value ->> 'xRepostSortAt'
                 FROM json_each(@additions)
                 RETURNING id, external_id AS externalId`,
                )
                .all({
                    sourceId,
                    observedAt,
                    webDate: sourceKind === "web" ? observedAt : null,
                    additions: JSON.stringify(additions),
                }) as { id: number; externalId: string }[];
            for (const { id, externalId } of inserted) {
                idsByExternalId.set(externalId, id);
                changedArticleIds.add(id);
            }
        }
        if (edits.length) {
            this.sqlite
                .prepare(
                    `UPDATE articles SET
                   title = value ->> 'title', url = value ->> 'url', author = value ->> 'author',
                   published_at = value ->> 'publishedAt', summary = value ->> 'summary',
                   image_url = value ->> 'imageUrl', media_json = value ->> 'media',
                   x_post_kind = value ->> 'xPostKind', x_quoted_id = value ->> 'xQuotedId',
                   x_thread_id = value ->> 'xThreadId', x_repost_sort_at = value ->> 'xRepostSortAt',
                   feed_content_html = value ->> 'feedContentHtml',
                   content_html = CASE WHEN NOT (value ->> 'resetExtraction') THEN content_html END,
                   content_source = CASE WHEN NOT (value ->> 'resetExtraction') THEN content_source END,
                   extraction_status = CASE WHEN value ->> 'resetExtraction' THEN 'feed' ELSE extraction_status END,
                   extraction_worker = CASE WHEN NOT (value ->> 'resetExtraction') THEN extraction_worker END,
                   extraction_error = CASE WHEN NOT (value ->> 'resetExtraction') THEN extraction_error END,
                   content_revision = content_revision + (value ->> 'revisionChanged')
                 FROM json_each(?) WHERE articles.id = value ->> 'id'`,
                )
                .run(JSON.stringify(edits));
        }

        // A newly visible opening also belongs to parts missing from this
        // response, including posts already delivered to other readers.
        for (const [later, first] of earlierThreadRoots(overlaps)) {
            retainedThreads.delete(later);
            retainedThreads.add(first);
            const moved = this.sqlite
                .prepare<[string, number, string], number>(
                    `UPDATE articles SET x_thread_id = ?, x_post_kind = 'self-reply'
                WHERE source_id = ? AND x_thread_id = ? RETURNING id`,
                )
                .pluck()
                .all(first, sourceId, later);
            for (const id of moved) {
                changedArticleIds.add(id);
            }
        }

        // Keep verified parts in the shared preview and initial delivery
        // while the timeline still refers to a thread, even if a later
        // conversation page ends early.
        const entries: SnapshotEntry[] = [...items.values()];
        if (retainedThreads.size) {
            const previous = this.sqlite
                .prepare<[number, string], SnapshotEntry & { id: number }>(
                    `SELECT articles.id, external_id AS externalId, published_at AS publishedAt
                FROM source_entries JOIN articles ON articles.id = source_entries.article_id
                WHERE source_entries.source_id = ?
                  AND x_thread_id IN (SELECT value FROM json_each(?))`,
                )
                .all(sourceId, JSON.stringify([...retainedThreads]));
            for (const post of previous) {
                if (!idsByExternalId.has(post.externalId)) {
                    idsByExternalId.set(post.externalId, post.id);
                    entries.push(post);
                }
            }
        }
        // Preserve the publisher's order when one or more posts are undated.
        if (entries.every(({ publishedAt }) => publishedAt !== null)) {
            entries.sort(byNewestEntry);
        }
        const ids = JSON.stringify(
            entries.map((item) => idsByExternalId.get(item.externalId)),
        );
        this.sqlite
            .prepare(
                `INSERT INTO source_snapshots (source_id, etag) VALUES (?, ?)
             ON CONFLICT(source_id) DO UPDATE SET etag = excluded.etag`,
            )
            .run(sourceId, etag);
        // Keep entries present in both responses. Removing an entry releases
        // the public body if it has no library owners.
        this.sqlite
            .prepare(
                `DELETE FROM source_entries WHERE source_id = ?
             AND article_id NOT IN (SELECT value FROM json_each(?))`,
            )
            .run(sourceId, ids);
        this.sqlite
            .prepare(
                `INSERT INTO source_entries (source_id, article_id, position)
             SELECT ?, value, key FROM json_each(?) WHERE true
             ON CONFLICT(article_id) DO UPDATE SET position = excluded.position
             WHERE position <> excluded.position`,
            )
            .run(sourceId, ids);
        this.sqlite
            .prepare(
                `DELETE FROM source_posts WHERE source_id = ? AND posted_at < (
               SELECT posted_at FROM source_posts
               WHERE source_id = ? AND posted_at <= ? ORDER BY posted_at DESC LIMIT 1 OFFSET ?
             )`,
            )
            .run(sourceId, sourceId, observedAt, POSTING_GAP_LIMIT);
        return changedArticleIds;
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
            .prepare(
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
            }) as number[];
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
            .prepare(
                `SELECT articles.id, articles.external_id AS externalId, articles.url, articles.title
             ${currentEntries}
             ${eligibleEntries}
               AND NOT EXISTS (SELECT 1 FROM feed_articles
                   WHERE feed_id = @feedId AND article_id = articles.id)
             ORDER BY entry.position`,
            )
            .all({ feedId }) as Array<{
            id: number;
            externalId: string;
            url: string | null;
            title: string;
        }>;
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
