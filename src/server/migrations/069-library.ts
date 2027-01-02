import { xPostId } from "../../shared/x.js";
import { resolveYouTubeFeed } from "../../shared/youtube.js";
import { xPostKind, xQuotedId } from "../features/feeds/x/post.js";
import { RuleRepository } from "../features/rules/repository.js";
import { accountLibrary } from "./account-library.js";
import type { Migration } from "./migration.js";

export const library: Migration[] = [
    {
        version: 69,
        foreignKeysOff: true,
        sql: accountLibrary,
        // Rebuild the derived matches without replaying mark-as-read actions.
        after: (database) =>
            new RuleRepository(database).matches.rebuildMatches(),
    },
    {
        version: 70,
        // With foreign keys enabled, deleting an unused source also releases
        // its posting history and publisher cooldowns.
        sql: `DELETE FROM feed_sources
              WHERE NOT EXISTS (SELECT 1 FROM feeds WHERE source_id = feed_sources.id)
                AND NOT EXISTS (SELECT 1 FROM articles WHERE source_id = feed_sources.id)`,
    },
    {
        version: 71,
        // A successful delivery considered every entry in this snapshot.
        // Preserve the skips when duplicate windows expire. Paused and
        // quota-blocked subscriptions still need to try their deliveries.
        sql: `INSERT OR IGNORE INTO ignored_feed_articles (feed_id, external_id)
              SELECT feeds.id, articles.external_id
              FROM feeds JOIN source_entries entry ON entry.source_id = feeds.source_id
              JOIN articles ON articles.id = entry.article_id
              WHERE feeds.initialized_at IS NOT NULL AND feeds.paused = 0 AND feeds.delivery_error IS NULL
                AND NOT EXISTS (SELECT 1 FROM feed_articles
                                WHERE feed_id = feeds.id AND article_id = entry.article_id)`,
        after(database, xMirrors) {
            // Mirrors used their own URLs as IDs for some posts. Keep all
            // existing reader history where two mirrors delivered the same post.
            const sources = `SELECT id FROM feed_sources
                WHERE source_kind = 'published' AND feed_url LIKE 'https://x.com/%'`;
            database.function("x_post_id", xPostId);
            database.function("x_mirror_post_id", (url: string) =>
                xPostId(xMirrors.resolve(url, url)),
            );
            database.exec(`
                UPDATE OR IGNORE articles SET external_id = x_post_id(url)
                WHERE source_id IN (${sources}) AND external_id LIKE '%/status/%';

                UPDATE OR IGNORE ignored_feed_articles SET external_id = x_mirror_post_id(external_id)
                WHERE feed_id IN (SELECT id FROM feeds WHERE source_id IN (${sources}))
                  AND external_id LIKE '%/status/%';
            `);
        },
    },
    {
        version: 72,
        sql: `ALTER TABLE library_articles ADD COLUMN read_at TEXT;
              CREATE INDEX library_recent_reads_idx ON library_articles(user_id, read_at DESC)
              WHERE read_at IS NOT NULL;`,
    },
    {
        version: 73,
        sql: `ALTER TABLE articles ADD COLUMN x_post_kind TEXT;
              ALTER TABLE articles ADD COLUMN x_quoted_id TEXT;`,
        after(database) {
            // Older imports dropped the RSS title. We can still recover
            // the writer and the direct quote. Refresh restores reply labels.
            database.function("x_post_kind", xPostKind);
            database.function("x_quoted_id", xQuotedId);
            database.exec(`
                UPDATE articles
                SET x_post_kind = x_post_kind(feed_url, articles.url, articles.title),
                    x_quoted_id = x_quoted_id(feed_content_html)
                FROM feed_sources
                WHERE articles.source_id = feed_sources.id AND source_kind = 'published'
                  AND feed_url LIKE 'https://x.com/%'
            `);
        },
    },
    {
        version: 74,
        sql: "ALTER TABLE settings ADD COLUMN group_related_articles INTEGER NOT NULL DEFAULT 1;",
    },
    {
        version: 75,
        sql: `ALTER TABLE feeds ADD COLUMN x_replies INTEGER NOT NULL DEFAULT 0;
              ALTER TABLE feeds ADD COLUMN x_retweets INTEGER NOT NULL DEFAULT 0;
              ALTER TABLE articles ADD COLUMN x_thread_id TEXT;`,
    },
    {
        version: 76,
        after(database, xMirrors) {
            // A refresh won't repair older posts that have left the timeline.
            // Change only the displayed addresses. Keep article IDs, reading
            // history, saved translations and the publisher's entry IDs intact.
            database.function(
                "x_subscription_url",
                (url: string) => xMirrors.timeline(url)?.feedUrl ?? url,
            );
            database.function(
                "public_x_links",
                { deterministic: true },
                (value: string | null) => xMirrors.publicLinks(value),
            );
            database.exec(`
                UPDATE OR IGNORE feed_sources SET feed_url = x_subscription_url(feed_url)
                WHERE source_kind = 'published' AND feed_url IS NOT x_subscription_url(feed_url);
                UPDATE feed_sources SET last_error = 'Could not load posts from X. Try again later.'
                WHERE last_error LIKE 'Could not load X RSS from any configured instance.%';
            `);
            const fields = {
                feed_sources: ["title", "site_url", "last_error"],
                feeds: ["title", "site_url"],
                folders: ["name"],
                library_articles: ["saved_feed_title"],
                articles: [
                    "url",
                    "title",
                    "author",
                    "summary",
                    "image_url",
                    "feed_content_html",
                    "content_html",
                    "extraction_error",
                ],
                article_ai_summaries: ["summary_text"],
                article_ai_translations: ["translation_html"],
            };
            for (const [table, columns] of Object.entries(fields)) {
                const updates = columns.map(
                    (field) => `${field} = public_x_links(${field})`,
                );
                const changed = columns.map(
                    (field) => `${field} IS NOT public_x_links(${field})`,
                );
                database.exec(
                    `UPDATE ${table} SET ${updates.join(", ")} WHERE ${changed.join(" OR ")}`,
                );
            }
        },
    },
    {
        version: 77,
        sql: "ALTER TABLE articles ADD COLUMN x_repost_sort_at TEXT;",
    },
    // Existing feeds and OPML imports keep their rules. New channels have
    // either an individual preference or the connected account's folder rule.
    {
        version: 78,
        sql: `ALTER TABLE feeds ADD COLUMN youtube_shorts TEXT
            CHECK(youtube_shorts IN ('include', 'exclude', 'sync'));
        ALTER TABLE rules ADD COLUMN shorts_default INTEGER NOT NULL DEFAULT 0;
        -- Older setup created at most one global rule. Later copies belong to the reader.
        WITH media_rules AS (
            SELECT id, user_id, name, folder_id, youtube_generated,
                   conditions_json ->> '$[0].pattern' AS pattern
            FROM rules WHERE action = 'hide' AND feed_id IS NULL
              AND json_array_length(conditions_json) = 1
              AND conditions_json ->> '$[0].field' = 'media'
        )
        UPDATE rules SET shorts_default = 1 WHERE id IN (
            SELECT id FROM media_rules WHERE youtube_generated AND pattern = 'short'
            UNION ALL
            SELECT min(id) FROM media_rules WHERE folder_id IS NULL
              AND name = 'Hide YouTube Shorts' AND pattern = 'youtube short' GROUP BY user_id
        );`,
    },
    {
        version: 79,
        // Editing the definition of a generated rule cleared shorts_default
        // but left youtube_generated set. The edited rule belongs to the reader.
        sql: `ALTER TABLE rules ADD COLUMN owner TEXT NOT NULL DEFAULT 'reader'
              CHECK(owner IN ('reader', 'setup', 'youtube'));
            UPDATE rules SET owner = CASE WHEN youtube_generated THEN 'youtube' ELSE 'setup' END
              WHERE shorts_default = 1;
            ALTER TABLE rules DROP COLUMN shorts_default;
            ALTER TABLE rules DROP COLUMN youtube_generated;`,
    },
    {
        version: 80,
        // A refresh removed its row from the partial index. With no space
        // to insert it again, the worker could not release the claim.
        sql: `DROP INDEX feed_sources_due_idx;
              ALTER TABLE feed_sources ADD COLUMN delivery_error TEXT;`,
    },
    {
        version: 81,
        after(database) {
            // Look up existing snapshots under the same address as new
            // subscriptions. Never merge two sources with distinct histories.
            const sources = database
                .prepare<[], { id: number; address: string }>(
                    "SELECT id, feed_url AS address FROM feed_sources WHERE source_kind = 'published'",
                )
                .all();
            const update = database.prepare(
                "UPDATE OR IGNORE feed_sources SET feed_url = ? WHERE id = ?",
            );
            const placeholder = database.prepare(
                "UPDATE feeds SET title = ? WHERE source_id = ? AND title = ?",
            );
            for (const { id, address } of sources) {
                const url = resolveYouTubeFeed(address);
                if (!url || url === address) {
                    continue;
                }
                const { changes } = update.run(url, id);
                if (changes) {
                    placeholder.run(url, id, address);
                }
            }
        },
    },
    {
        version: 82,
        // Store the effective reading date in the index, including reposts.
        // A queue can then read millisecond timestamps without opening bodies.
        sql: `ALTER TABLE articles ADD COLUMN sort_at_ms INTEGER GENERATED ALWAYS AS (
                  round(unixepoch(coalesce(x_repost_sort_at, published_at, discovered_at), 'subsec') * 1000)
              ) VIRTUAL;
              DROP INDEX article_stats_idx;
              CREATE INDEX article_stats_idx ON articles(
                  id, published_at, sort_at_ms, content_bytes, stored_bytes
              );
              CREATE INDEX library_unread_idx ON library_articles(user_id, article_id)
                  WHERE is_read = 0;`,
    },
    {
        version: 83,
        // A publisher can correct a title or a thread without changing the
        // article ID. Keep only the latest such edit per article. New and
        // removed articles already change the list of IDs in the feed.
        sql: `CREATE TABLE headline_edits (
                  version INTEGER PRIMARY KEY AUTOINCREMENT,
                  article_id INTEGER NOT NULL UNIQUE REFERENCES articles(id) ON DELETE CASCADE
              );
              CREATE TRIGGER article_headline_changed
              AFTER UPDATE OF title, url, source_id, published_at, discovered_at,
                  x_repost_sort_at, x_post_kind, x_quoted_id, x_thread_id, media_json ON articles
              BEGIN
                  INSERT OR REPLACE INTO headline_edits (article_id) VALUES (NEW.id);
              END;`,
    },
];
