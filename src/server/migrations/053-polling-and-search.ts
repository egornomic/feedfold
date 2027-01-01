import { inputs } from "../../shared/api/inputs.js";
import { POSTING_GAP_LIMIT } from "../../shared/posting-frequency.js";
import {
    type FeedPollIntervalMinutes,
    normalizeFeedPollInterval,
} from "../../shared/reading-options.js";
import { firstSafeImageUrl } from "../content/images.js";
import {
    pollIntervalForPosts,
    staggeredPollAt,
} from "../features/feeds/schedule.js";
import {
    articleSearchTriggers,
    incompleteSnapshot,
} from "./account-library.js";
import type { Migration } from "./migration.js";

export const pollingAndSearch: Migration[] = [
    {
        version: 53,
        sql: `
      ALTER TABLE feed_sources
        RENAME COLUMN poll_interval_minutes TO previous_poll_interval_minutes;
      ALTER TABLE feed_sources ADD COLUMN poll_interval_minutes INTEGER NOT NULL DEFAULT 30
        CHECK(poll_interval_minutes IN (5, 10, 30, 180, 360, 720));
      UPDATE feed_sources SET poll_interval_minutes = CASE previous_poll_interval_minutes
        WHEN 20 THEN 30 WHEN 60 THEN 180 ELSE previous_poll_interval_minutes END;
      ALTER TABLE feed_sources DROP COLUMN previous_poll_interval_minutes;
      ALTER TABLE feed_sources DROP COLUMN activity_rate_per_hour;
      ALTER TABLE feed_sources DROP COLUMN last_scheduled_observation_at;

      ALTER TABLE articles ADD COLUMN schedule_posted_at TEXT;
      UPDATE articles SET schedule_posted_at = CASE
        WHEN published_at IS NOT NULL THEN published_at
        WHEN discovered_at > (
          SELECT MIN(initialized_at) FROM feeds WHERE feeds.source_id = articles.source_id
        ) THEN discovered_at
        ELSE NULL END;
      CREATE INDEX articles_source_schedule_posted_idx
        ON articles(source_id, schedule_posted_at DESC);
    `,
        after: (database) => {
            const completedAt = new Date().toISOString();
            const updateSettings = database.prepare(
                "UPDATE settings SET poll_interval_minutes = ? WHERE user_id = ?",
            );
            for (const settings of database
                .prepare("SELECT user_id, poll_interval_minutes FROM settings")
                .all() as Array<{
                user_id: number;
                poll_interval_minutes: number;
            }>) {
                updateSettings.run(
                    normalizeFeedPollInterval(settings.poll_interval_minutes),
                    settings.user_id,
                );
            }

            const updateSource = database.prepare(
                "UPDATE feed_sources SET poll_interval_minutes = ?, next_poll_at = ? WHERE id = ?",
            );
            for (const source of database
                .prepare(
                    "SELECT id, poll_interval_minutes, last_attempt_at FROM feed_sources",
                )
                .all() as Array<{
                id: number;
                poll_interval_minutes: FeedPollIntervalMinutes;
                last_attempt_at: string | null;
            }>) {
                const posts = database
                    .prepare(
                        `SELECT DISTINCT schedule_posted_at FROM articles
                     WHERE source_id = ? AND schedule_posted_at <= ?
                     ORDER BY schedule_posted_at DESC LIMIT ?`,
                    )
                    .pluck()
                    .all(
                        source.id,
                        completedAt,
                        POSTING_GAP_LIMIT + 1,
                    ) as string[];
                const interval = pollIntervalForPosts(
                    posts,
                    source.poll_interval_minutes,
                    completedAt,
                );
                const nextPollAt = new Date(
                    Date.parse(source.last_attempt_at ?? completedAt) +
                        interval * 60_000,
                ).toISOString();
                updateSource.run(interval, nextPollAt, source.id);
            }
        },
    },
    {
        version: 54,
        sql: `
      ALTER TABLE feed_sources ADD COLUMN publisher_hints TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE feed_sources ADD COLUMN publisher_not_before TEXT;
      ALTER TABLE feed_sources ADD COLUMN retry_after_at TEXT;
      ALTER TABLE feed_sources ADD COLUMN request_origin TEXT;
      CREATE TABLE feed_origin_cooldowns (
        origin TEXT PRIMARY KEY,
        retry_after_at TEXT NOT NULL
      );
    `,
        after(database) {
            const update = database.prepare(
                "UPDATE feed_sources SET next_poll_at = ? WHERE id = ?",
            );
            for (const source of database
                .prepare(`SELECT id, poll_interval_minutes, next_poll_at
        FROM feed_sources WHERE last_attempt_at IS NOT NULL AND next_poll_at IS NOT NULL`)
                .all() as Array<{
                id: number;
                poll_interval_minutes: number;
                next_poll_at: string;
            }>) {
                update.run(
                    new Date(
                        staggeredPollAt(
                            source.id,
                            source.poll_interval_minutes,
                            Date.parse(source.next_poll_at),
                        ),
                    ).toISOString(),
                    source.id,
                );
            }
        },
    },
    {
        version: 55,
        sql: `
      CREATE TABLE feed_source_cooldowns (
        source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
        origin TEXT NOT NULL,
        retry_after_at TEXT NOT NULL,
        PRIMARY KEY (source_id, origin)
      );
      INSERT INTO feed_source_cooldowns (source_id, origin, retry_after_at)
        SELECT id, request_origin, retry_after_at FROM feed_sources
        WHERE request_origin IS NOT NULL AND retry_after_at IS NOT NULL;
      ALTER TABLE feed_sources DROP COLUMN retry_after_at;
    `,
    },
    {
        version: 56,
        sql: "SELECT 1;",
        after(database) {
            const select = database.prepare(`
        SELECT id, url, content_html AS contentHtml, feed_content_html AS feedHtml
        FROM articles
        WHERE id > ? AND media_json IS NULL
          AND (content_html LIKE '%srcset=%' OR feed_content_html LIKE '%srcset=%')
        ORDER BY id LIMIT 50
      `);
            const update = database.prepare(
                "UPDATE articles SET image_url = ? WHERE id = ?",
            );
            let lastId = 0;
            while (true) {
                const rows = select.all(lastId) as Array<{
                    id: number;
                    url: string | null;
                    contentHtml: string | null;
                    feedHtml: string | null;
                }>;
                if (rows.length === 0) {
                    break;
                }
                for (const row of rows) {
                    const imageUrl =
                        firstSafeImageUrl(
                            row.contentHtml,
                            row.url ?? undefined,
                        ) ??
                        firstSafeImageUrl(row.feedHtml, row.url ?? undefined);
                    if (imageUrl) {
                        update.run(imageUrl, row.id);
                    }
                }
                lastId = rows.at(-1)?.id ?? lastId;
            }
        },
    },
    {
        version: 57,
        sql: `
      CREATE TABLE saved_articles (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        feed_title TEXT NOT NULL,
        is_read INTEGER NOT NULL,
        starred_at TEXT NOT NULL,
        PRIMARY KEY (user_id, article_id)
      );
      INSERT INTO saved_articles (user_id, article_id, feed_title, is_read, starred_at)
        SELECT feeds.user_id, articles.id, feeds.title, feed_articles.is_read,
               COALESCE(feed_articles.starred_at, articles.discovered_at)
        FROM feed_articles
        JOIN feeds ON feeds.id = feed_articles.feed_id
        JOIN articles ON articles.id = feed_articles.article_id
        WHERE feed_articles.is_starred = 1
        ORDER BY feed_articles.starred_at DESC
        ON CONFLICT(user_id, article_id) DO NOTHING;
      CREATE INDEX saved_articles_order_idx ON saved_articles(user_id, starred_at DESC);
      CREATE INDEX saved_articles_article_idx ON saved_articles(article_id);
      DROP INDEX feed_articles_starred_at_idx;
      ALTER TABLE feed_articles DROP COLUMN is_starred;
      ALTER TABLE feed_articles DROP COLUMN starred_at;

      CREATE TRIGGER saved_article_read_state AFTER UPDATE OF is_read ON feed_articles
      BEGIN
        UPDATE saved_articles SET is_read = NEW.is_read
        WHERE article_id = NEW.article_id
          AND user_id = (SELECT user_id FROM feeds WHERE id = NEW.feed_id);
      END;

      CREATE VIEW account_articles AS
        SELECT feeds.user_id, feed_articles.article_id, feeds.id AS feed_id,
               feeds.title AS feed_title, feeds.folder_id, feed_articles.is_read,
               saved_articles.article_id IS NOT NULL AS is_starred, saved_articles.starred_at
        FROM feed_articles
        JOIN feeds ON feeds.id = feed_articles.feed_id
        LEFT JOIN saved_articles ON saved_articles.user_id = feeds.user_id
          AND saved_articles.article_id = feed_articles.article_id
        UNION ALL
        SELECT saved_articles.user_id, saved_articles.article_id, NULL,
               saved_articles.feed_title, NULL, saved_articles.is_read, 1, saved_articles.starred_at
        FROM saved_articles
        WHERE NOT EXISTS (
          SELECT 1 FROM feed_articles
          JOIN feeds ON feeds.id = feed_articles.feed_id
          WHERE feeds.user_id = saved_articles.user_id
            AND feed_articles.article_id = saved_articles.article_id
        );
    `,
    },
    {
        version: 58,
        sql: `
      DROP VIEW account_articles;
      ALTER TABLE saved_articles RENAME COLUMN starred_at TO saved_at;

      CREATE VIEW account_articles AS
        SELECT feeds.user_id, feed_articles.article_id, feeds.id AS feed_id,
               feeds.title AS feed_title, feeds.folder_id, feed_articles.is_read,
               saved_articles.article_id IS NOT NULL AS is_saved, saved_articles.saved_at
        FROM feed_articles
        JOIN feeds ON feeds.id = feed_articles.feed_id
        LEFT JOIN saved_articles ON saved_articles.user_id = feeds.user_id
          AND saved_articles.article_id = feed_articles.article_id
        UNION ALL
        SELECT saved_articles.user_id, saved_articles.article_id, NULL,
               saved_articles.feed_title, NULL, saved_articles.is_read, 1, saved_articles.saved_at
        FROM saved_articles
        WHERE NOT EXISTS (
          SELECT 1 FROM feed_articles
          JOIN feeds ON feeds.id = feed_articles.feed_id
          WHERE feeds.user_id = saved_articles.user_id
            AND feed_articles.article_id = saved_articles.article_id
        );
    `,
    },

    {
        version: 59,
        sql: `
      CREATE VIRTUAL TABLE article_search USING fts5(
        title, author, summary, feed_text, content_text, tokenize='trigram'
      );
      INSERT INTO article_search(rowid, title, author, summary, feed_text, content_text)
        SELECT id, title, author, summary,
               article_text(feed_content_html), article_text(content_html)
        FROM articles;

      ${articleSearchTriggers}
      ANALYZE;
    `,
    },
    {
        version: 60,
        sql: "ALTER TABLE feed_sources DROP COLUMN health_status;",
    },
    {
        version: 61,
        // Reserved. Version 69 rebuilds these matches from visible text.
    },
    {
        version: 62,
        sql: `ALTER TABLE feeds ADD COLUMN sort_direction TEXT
            CHECK(sort_direction IN ('newest', 'oldest'));
            ALTER TABLE feeds ADD COLUMN delivery_error TEXT;
            ALTER TABLE feed_sources ADD COLUMN current_article_ids TEXT NOT NULL DEFAULT '[]';
            -- Earlier versions only retained history. Seed the last known cache
            -- until the next full publisher response replaces it.
            UPDATE feed_sources SET current_article_ids = (
                SELECT json_group_array(id) FROM (
                    SELECT id FROM articles WHERE source_id = feed_sources.id
                    ORDER BY COALESCE(published_at, discovered_at) DESC, id DESC LIMIT 500
                )
            );`,
    },
    {
        version: 63,
        // Existing subscribers also need a full response if an earlier cleanup
        // removed entries while the source still had a valid publisher ETag.
        sql: `UPDATE feed_sources SET etag = NULL, last_modified = NULL
              WHERE ${incompleteSnapshot}`,
    },
    {
        version: 64,
        // Only publisher responses can supply a shared website link. Keep
        // existing links on their subscriptions until the next full refresh.
        sql: `ALTER TABLE feeds ADD COLUMN site_url TEXT;
              UPDATE feeds SET site_url = (
                  SELECT site_url FROM feed_sources WHERE id = feeds.source_id
              ) WHERE source_id IN (SELECT id FROM feed_sources WHERE source_kind = 'published');
              UPDATE feed_sources SET site_url = NULL, etag = NULL
              WHERE source_kind = 'published' AND site_url IS NOT NULL;`,
        after(database) {
            const links = database
                .prepare(
                    "SELECT DISTINCT site_url FROM feeds WHERE site_url IS NOT NULL",
                )
                .pluck()
                .all();
            const clear = database.prepare(
                "UPDATE feeds SET site_url = NULL WHERE site_url = ?",
            );
            for (const link of links) {
                if (!inputs.url.shape.url.safeParse(link).success) {
                    clear.run(link);
                }
            }
        },
    },
    {
        version: 65,
        // Remember only the highest deleted ID per table. This avoids
        // rewriting the entire article archive to add AUTOINCREMENT.
        sql: `CREATE TABLE deleted_ids (table_name TEXT PRIMARY KEY, id INTEGER NOT NULL);`,
        after(database) {
            for (const table of [
                "users",
                "feed_sources",
                "feeds",
                "articles",
                "folders",
                "rules",
            ]) {
                database.exec(`
                    CREATE TRIGGER ${table}_remember_id AFTER DELETE ON ${table} BEGIN
                        INSERT INTO deleted_ids(table_name, id) VALUES ('${table}', OLD.id)
                        ON CONFLICT(table_name) DO UPDATE SET id = excluded.id
                        WHERE excluded.id > deleted_ids.id;
                    END;
                `);
            }
        },
    },
    {
        version: 66,
        // Former default folders now inherit. Preserve newest-first exceptions
        // inside oldest-first folders when enabling parent inheritance.
        sql: `ALTER TABLE settings ADD COLUMN ordering TEXT NOT NULL DEFAULT 'chronological';
              ALTER TABLE settings ADD COLUMN sort_direction TEXT NOT NULL DEFAULT 'newest'
                CHECK(sort_direction IN ('newest', 'oldest'));
              ALTER TABLE folders ADD COLUMN ordering TEXT;
              ALTER TABLE folders RENAME COLUMN sort_direction TO previous_direction;
              ALTER TABLE folders ADD COLUMN sort_direction TEXT
                CHECK(sort_direction IN ('newest', 'oldest'));
              UPDATE folders SET sort_direction = previous_direction
              WHERE previous_direction = 'oldest' OR parent_id IN (
                SELECT id FROM folders WHERE previous_direction = 'oldest'
              );
              ALTER TABLE folders DROP COLUMN previous_direction;`,
    },
    {
        version: 67,
        // Stored HTML has lost the label class. Match only this publisher's figure and note markup.
        sql: `UPDATE articles
              SET feed_content_html = replace(replace(feed_content_html,
                    '<figure>\n ⊕\n \n <span><img', '<figure><span><img'),
                    '<div>⊕<span>', '<div><span>'),
                  summary = CASE WHEN summary LIKE '⊕ %' THEN substr(summary, 3)
                                 ELSE replace(summary, ' ⊕', ' ') END,
                  content_revision = content_revision + 1
              WHERE url LIKE 'https://rudolf.observer/%'
                AND (feed_content_html LIKE '%<figure>\n ⊕\n \n <span><img%'
                  OR feed_content_html LIKE '%<div>⊕<span>%');`,
    },
    {
        version: 68,
        // Replace the action constraint in place to preserve rule references and matches.
        sql: `ALTER TABLE rules RENAME COLUMN action TO old_action;
              ALTER TABLE rules ADD COLUMN action TEXT NOT NULL DEFAULT 'hide'
                CHECK(action IN ('hide', 'mark_read', 'keep', 'hide_content'));
              UPDATE rules SET action = old_action;
              ALTER TABLE rules DROP COLUMN old_action;`,
    },
];
