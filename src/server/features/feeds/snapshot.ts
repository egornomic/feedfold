import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import {
    byNewestEntry,
    type FeedEntryDate,
} from "../../../shared/feed-preview.js";
import { POSTING_GAP_LIMIT } from "../../../shared/posting-frequency.js";
import type { Article, FeedSourceKind } from "../../../shared/types.js";
import type { XPostKind } from "../../../shared/x.js";
import { now } from "../../sqlite.js";
import type { ParsedArticle, ParsedFeed } from "./publication.js";
import { earlierThreadRoots } from "./x/thread-roots.js";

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

function updateSource(
    sqlite: Sqlite.Database,
    sourceId: number,
    parsed: ParsedFeed,
) {
    const observedAt = now();
    if (parsed.siteUrl) {
        sqlite
            .prepare(
                "UPDATE feeds SET site_url = NULL WHERE source_id = ? AND site_url IS NOT NULL",
            )
            .run(sourceId);
    }
    sqlite
        .prepare(
            `UPDATE feeds
             SET title = ?, updated_at = ?
             WHERE source_id = ?
               AND title = (SELECT feed_url FROM feed_sources WHERE id = ?)`,
        )
        .run(parsed.title, observedAt, sourceId, sourceId);
    const source = sqlite
        .prepare<
            [string, string | null, string, string, number, number],
            { sourceKind: FeedSourceKind; lastSuccessAt: string | null }
        >(
            `UPDATE feed_sources
             SET title = ?, site_url = COALESCE(?, site_url),
                 updated_at = ?, publisher_hints = ?,
                 last_match_count = CASE WHEN source_kind = 'web' THEN ? END
             WHERE id = ?
             RETURNING source_kind AS sourceKind, last_success_at AS lastSuccessAt`,
        )
        .get(
            parsed.title,
            parsed.siteUrl,
            observedAt,
            JSON.stringify({
                ttl: parsed.ttl,
                skipHours: parsed.skipHours,
                skipDays: parsed.skipDays,
            }),
            parsed.articles.length,
            sourceId,
        );
    assert(source, "The refreshed feed source is missing");
    return { sourceId, observedAt, ...source };
}

function articleEdit(
    sourceKind: FeedSourceKind,
    existing: ExistingEntry,
    article: ParsedArticle,
) {
    // A later RSS-only response cannot disprove a verified thread.
    const xThreadId = article.xThreadId ?? existing.xThreadId;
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
    const feedChanged = existing.feedContentHtml !== article.feedContentHtml;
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
        return {
            ...article,
            id: existing.id,
            xPostKind,
            xThreadId,
            publishedAt,
            imageUrl,
            resetExtraction,
            revisionChanged,
        };
    }
    return null;
}

function insertArticles(
    sqlite: Sqlite.Database,
    { sourceId, observedAt, sourceKind }: ReturnType<typeof updateSource>,
    additions: ParsedArticle[],
) {
    if (!additions.length) {
        return [];
    }
    return sqlite
        .prepare<
            {
                sourceId: number;
                observedAt: string;
                webDate: string | null;
                additions: string;
            },
            { id: number; externalId: string }
        >(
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
        });
}

function updateArticles(
    sqlite: Sqlite.Database,
    edits: NonNullable<ReturnType<typeof articleEdit>>[],
) {
    sqlite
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

function storeArticles(
    sqlite: Sqlite.Database,
    source: ReturnType<typeof updateSource>,
    articles: Iterable<ParsedArticle>,
) {
    const { sourceId, sourceKind, lastSuccessAt, observedAt } = source;
    const changedArticleIds = new Set<number>();
    const idsByExternalId = new Map<string, number>();
    const retainedThreads = new Set<string>();
    const overlaps: [string, string][] = [];
    const additions = [];
    const edits = [];
    const findExisting = sqlite.prepare<[number, string], ExistingEntry>(
        `SELECT id, title, url, author, published_at AS publishedAt, summary,
              image_url AS imageUrl, media_json AS mediaJson,
              x_post_kind AS xPostKind, x_quoted_id AS xQuotedId, x_thread_id AS xThreadId,
              x_repost_sort_at AS xRepostSortAt,
              feed_content_html AS feedContentHtml, extraction_status AS extractionStatus
       FROM articles WHERE source_id = ? AND external_id = ?`,
    );
    const addPost = sqlite.prepare(
        "INSERT OR IGNORE INTO source_posts(source_id, posted_at) VALUES (?, ?)",
    );
    for (const article of articles) {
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
        const edit = articleEdit(sourceKind, existing, article);
        const xThreadId = edit?.xThreadId ?? existing.xThreadId;
        if (xThreadId !== null) {
            retainedThreads.add(xThreadId);
            if (existing.xThreadId && existing.xThreadId !== xThreadId) {
                overlaps.push([existing.xThreadId, xThreadId]);
            }
        }
        if (edit) {
            edits.push(edit);
            changedArticleIds.add(id);
        }
    }

    // Batch writes so the full-text index can merge a whole response
    // instead of flushing a new segment for each individual story.
    for (const { id, externalId } of insertArticles(
        sqlite,
        source,
        additions,
    )) {
        idsByExternalId.set(externalId, id);
        changedArticleIds.add(id);
    }
    if (edits.length) {
        updateArticles(sqlite, edits);
    }

    // A newly visible opening also belongs to parts missing from this
    // response, including posts already delivered to other readers.
    for (const [later, first] of earlierThreadRoots(overlaps)) {
        retainedThreads.delete(later);
        retainedThreads.add(first);
        const moved = sqlite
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

    return { idsByExternalId, retainedThreads, changedArticleIds };
}

export function storeSnapshot(
    sqlite: Sqlite.Database,
    sourceId: number,
    parsed: ParsedFeed,
    etag: string | null,
): Set<number> {
    const source = updateSource(sqlite, sourceId, parsed);
    // An external ID identifies one public article within a source.
    // For repeated entries keep the last content at the first position.
    const items = new Map(
        parsed.articles.map((item) => [item.externalId, item]),
    );
    const { idsByExternalId, retainedThreads, changedArticleIds } =
        storeArticles(sqlite, source, items.values());

    // Keep verified parts in the shared preview and initial delivery
    // while the timeline still refers to a thread, even if a later
    // conversation page ends early.
    const entries: SnapshotEntry[] = [...items.values()];
    if (retainedThreads.size) {
        const previous = sqlite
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
    sqlite
        .prepare(
            `INSERT INTO source_snapshots (source_id, etag) VALUES (?, ?)
             ON CONFLICT(source_id) DO UPDATE SET etag = excluded.etag`,
        )
        .run(sourceId, etag);
    // Keep entries present in both responses. Removing an entry releases
    // the public body if it has no library owners.
    sqlite
        .prepare(
            `DELETE FROM source_entries WHERE source_id = ?
             AND article_id NOT IN (SELECT value FROM json_each(?))`,
        )
        .run(sourceId, ids);
    sqlite
        .prepare(
            `INSERT INTO source_entries (source_id, article_id, position)
             SELECT ?, value, key FROM json_each(?) WHERE true
             ON CONFLICT(article_id) DO UPDATE SET position = excluded.position
             WHERE position <> excluded.position`,
        )
        .run(sourceId, ids);
    sqlite
        .prepare(
            `DELETE FROM source_posts WHERE source_id = ? AND posted_at < (
               SELECT posted_at FROM source_posts
               WHERE source_id = ? AND posted_at <= ? ORDER BY posted_at DESC LIMIT 1 OFFSET ?
             )`,
        )
        .run(sourceId, sourceId, source.observedAt, POSTING_GAP_LIMIT);
    return changedArticleIds;
}
