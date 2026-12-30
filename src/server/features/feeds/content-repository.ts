import type Sqlite from "better-sqlite3";
import { POSTING_GAP_LIMIT } from "../../../shared/posting-frequency.js";
import type { FeedSourceKind } from "../../../shared/types.js";
import { now, type ParsedFeed, type Row } from "../shared.js";
import type { SourceSubscription } from "./repository.js";

const currentEntries = `FROM source_entries entry
    JOIN articles ON articles.id = entry.article_id
    JOIN feeds ON feeds.source_id = entry.source_id AND feeds.id = @feedId`;

// Allow late arrivals. A fixed cutoff keeps posts published during an outage.
const eligibleEntries = `WHERE (feeds.initialized_at IS NULL OR articles.published_at IS NULL
        OR articles.published_at >= strftime('%Y-%m-%dT%H:%M:%fZ', feeds.initialized_at, '-14 days'))
    AND NOT EXISTS (SELECT 1 FROM ignored_feed_articles
                    WHERE feed_id = feeds.id AND external_id = articles.external_id)`;

export class FeedContentRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    storeSnapshot(
        sourceId: number,
        parsed: ParsedFeed,
        etag: string | null,
    ): Set<number> {
        const changedArticleIds = new Set<number>();
        const idsByExternalId = new Map<string, number>();
        // An external ID identifies one public article within a source.
        // For repeated entries keep the last content at the first position.
        const items = [
            ...new Map(
                parsed.articles.map((item) => [item.externalId, item]),
            ).values(),
        ];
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
        const findExisting = this.sqlite.prepare(
            `SELECT id, title, url, author, published_at AS publishedAt, summary,
              image_url AS imageUrl, media_json AS mediaJson,
              x_post_kind AS xPostKind, x_quoted_id AS xQuotedId,
              feed_content_html AS feedContentHtml, extraction_status AS extractionStatus
       FROM articles WHERE source_id = ? AND external_id = ?`,
        );
        const addPost = this.sqlite.prepare(
            "INSERT OR IGNORE INTO source_posts(source_id, posted_at) VALUES (?, ?)",
        );
        for (const article of items) {
            const existing = findExisting.get(sourceId, article.externalId) as
                | Row
                | undefined;
            if (!existing) {
                additions.push(article);
                const postedAt =
                    article.publishedAt ??
                    (lastSuccessAt === null ? null : observedAt);
                if (postedAt) {
                    addPost.run(sourceId, postedAt);
                }
                continue;
            }

            const id = Number(existing.id);
            idsByExternalId.set(article.externalId, id);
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
                existing.xPostKind !== (article.xPostKind ?? null) ||
                existing.xQuotedId !== (article.xQuotedId ?? null) ||
                existing.mediaJson !==
                    (article.media ? JSON.stringify(article.media) : null) ||
                existing.imageUrl !== imageUrl
            ) {
                edits.push({
                    ...article,
                    id,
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
                   summary, image_url, media_json, feed_content_html, x_post_kind, x_quoted_id
                 )
                 SELECT @sourceId, value ->> 'externalId', value ->> 'title', value ->> 'url',
                   value ->> 'author', coalesce(value ->> 'publishedAt', @webDate), @observedAt,
                   value ->> 'summary', value ->> 'imageUrl', value ->> 'media',
                   value ->> 'feedContentHtml', value ->> 'xPostKind', value ->> 'xQuotedId'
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

        // Preserve the publisher's order when one or more posts are undated.
        if (items.every(({ publishedAt }) => publishedAt !== null)) {
            items.sort((a, b) =>
                String(b.publishedAt).localeCompare(String(a.publishedAt)),
            );
        }
        const ids = JSON.stringify(
            items.map((item) => idsByExternalId.get(item.externalId)),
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

    // Existing library items need only a subscription link. They consume no
    // extra storage and stay available even when delivery of new items fails.
    linkExisting(
        { userId, feedId }: SourceSubscription,
        initialArticleLimit?: number,
    ): number[] {
        return this.sqlite
            .prepare(
                `INSERT INTO feed_articles (user_id,feed_id,article_id,delivered_at)
             SELECT @userId, @feedId, entry.article_id, @deliveredAt
             ${currentEntries}
             JOIN feed_sources ON feed_sources.id = entry.source_id
             JOIN library_articles library ON library.article_id = entry.article_id AND library.user_id = @userId
             ${eligibleEntries}
               AND (@limit IS NULL OR entry.position < @limit)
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
                limit: initialArticleLimit ?? null,
                deliveredAt: now(),
            }) as number[];
    }

    deliverNew(
        { userId, feedId }: SourceSubscription,
        sourceId: number,
        initialArticleLimit?: number,
    ): number[] {
        const added: number[] = [];
        if (initialArticleLimit !== undefined) {
            this.sqlite
                .prepare(
                    `INSERT OR IGNORE INTO ignored_feed_articles (feed_id, external_id)
                 SELECT @feedId, articles.external_id
                 ${currentEntries} WHERE entry.position >= @limit`,
                )
                .run({ feedId, limit: initialArticleLimit });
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
