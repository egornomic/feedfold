import { youtubeMediaFromUrl } from "../../shared/youtube.js";
import { firstSafeImageUrl } from "../content/images.js";
import type { Migration } from "./migration.js";

export const accounts: Migration[] = [
    {
        version: 1,
        sql: `
    CREATE TABLE folders (
      id INTEGER PRIMARY KEY,
      parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE feeds (
      id INTEGER PRIMARY KEY,
      folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      feed_url TEXT NOT NULL UNIQUE,
      site_url TEXT,
      paused INTEGER NOT NULL DEFAULT 0,
      refreshing INTEGER NOT NULL DEFAULT 0,
      etag TEXT,
      last_modified TEXT,
      last_attempt_at TEXT,
      last_success_at TEXT,
      last_http_status INTEGER,
      last_error TEXT,
      next_poll_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE articles (
      id INTEGER PRIMARY KEY,
      feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
      external_id TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      author TEXT,
      published_at TEXT,
      discovered_at TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      feed_content_html TEXT,
      content_html TEXT,
      content_source TEXT CHECK(content_source IN ('article', 'feed')),
      extraction_status TEXT NOT NULL DEFAULT 'pending'
        CHECK(extraction_status IN ('pending', 'processing', 'complete', 'failed', 'feed')),
      extraction_error TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      is_starred INTEGER NOT NULL DEFAULT 0,
      UNIQUE(feed_id, external_id)
    );

    CREATE TABLE rules (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
      folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
      field TEXT NOT NULL CHECK(field IN ('title', 'author', 'summary', 'content', 'any')),
      pattern TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('hide', 'mark_read')),
      enabled INTEGER NOT NULL DEFAULT 1,
      matched_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE article_rule_matches (
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
      rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
      PRIMARY KEY(article_id, rule_id)
    );

    CREATE TABLE settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      poll_interval_minutes INTEGER NOT NULL,
      single_key_shortcuts INTEGER NOT NULL
    );

    CREATE INDEX articles_feed_id_idx ON articles(feed_id);
    CREATE INDEX articles_read_idx ON articles(is_read);
    CREATE INDEX articles_starred_idx ON articles(is_starred);
    CREATE INDEX articles_published_idx ON articles(published_at DESC);
    CREATE INDEX feeds_folder_id_idx ON feeds(folder_id);
    CREATE INDEX rules_feed_id_idx ON rules(feed_id);
    CREATE INDEX rules_folder_id_idx ON rules(folder_id);
    INSERT INTO settings (id, poll_interval_minutes, single_key_shortcuts) VALUES (1, 20, 1);
  `,
    },
    {
        version: 2,
        sql: `
      ALTER TABLE settings ADD COLUMN mark_read_on_scroll INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE articles ADD COLUMN image_url TEXT;
      UPDATE articles
      SET content_html = NULL,
          content_source = NULL,
          extraction_status = 'pending',
          extraction_error = NULL,
          image_url = NULL
      WHERE extraction_status IN ('complete', 'processing')
        AND (
          lower(url) LIKE '%.mp4'
          OR instr(lower(url), '.mp4?') > 0
          OR instr(lower(url), '.mp4#') > 0
        );
    `,
        after: (database) => {
            const rows = database
                .prepare(
                    `SELECT id, url, content_html AS contentHtml,
                         feed_content_html AS feedContentHtml
           FROM articles
           WHERE content_html IS NOT NULL OR feed_content_html IS NOT NULL`,
                )
                .all() as Array<{
                id: number;
                url: string | null;
                contentHtml: string | null;
                feedContentHtml: string | null;
            }>;
            const update = database.prepare(
                "UPDATE articles SET image_url = ? WHERE id = ?",
            );
            for (const row of rows) {
                const baseUrl = row.url ?? undefined;
                const imageUrl =
                    firstSafeImageUrl(row.contentHtml, baseUrl) ??
                    firstSafeImageUrl(row.feedContentHtml, baseUrl);
                update.run(imageUrl, row.id);
            }
        },
    },
    {
        version: 3,
        foreignKeysOff: true,
        sql: `
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_hash TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO users (id, username, password_hash, enabled, created_at, updated_at)
      VALUES (1, '__legacy_owner__', '', 0, datetime('now'), datetime('now'));

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      ALTER TABLE folders RENAME TO folders_v2;
      ALTER TABLE feeds RENAME TO feeds_v2;
      ALTER TABLE articles RENAME TO articles_v2;
      ALTER TABLE rules RENAME TO rules_v2;
      ALTER TABLE article_rule_matches RENAME TO article_rule_matches_v2;
      ALTER TABLE settings RENAME TO settings_v2;

      DROP INDEX IF EXISTS articles_feed_id_idx;
      DROP INDEX IF EXISTS articles_read_idx;
      DROP INDEX IF EXISTS articles_starred_idx;
      DROP INDEX IF EXISTS articles_published_idx;
      DROP INDEX IF EXISTS feeds_folder_id_idx;
      DROP INDEX IF EXISTS rules_feed_id_idx;
      DROP INDEX IF EXISTS rules_folder_id_idx;

      CREATE TABLE folders (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE feeds (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        feed_url TEXT NOT NULL,
        site_url TEXT,
        paused INTEGER NOT NULL DEFAULT 0,
        refreshing INTEGER NOT NULL DEFAULT 0,
        etag TEXT,
        last_modified TEXT,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_http_status INTEGER,
        last_error TEXT,
        next_poll_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, feed_url)
      );

      CREATE TABLE articles (
        id INTEGER PRIMARY KEY,
        feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT,
        author TEXT,
        published_at TEXT,
        discovered_at TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        feed_content_html TEXT,
        content_html TEXT,
        content_source TEXT CHECK(content_source IN ('article', 'feed')),
        extraction_status TEXT NOT NULL DEFAULT 'pending'
          CHECK(extraction_status IN ('pending', 'processing', 'complete', 'failed', 'feed')),
        extraction_error TEXT,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_starred INTEGER NOT NULL DEFAULT 0,
        image_url TEXT,
        UNIQUE(feed_id, external_id)
      );

      CREATE TABLE rules (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
        folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
        field TEXT NOT NULL CHECK(field IN ('title', 'author', 'summary', 'content', 'any')),
        pattern TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('hide', 'mark_read')),
        enabled INTEGER NOT NULL DEFAULT 1,
        matched_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE article_rule_matches (
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
        PRIMARY KEY(article_id, rule_id)
      );

      CREATE TABLE settings (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        poll_interval_minutes INTEGER NOT NULL,
        single_key_shortcuts INTEGER NOT NULL,
        mark_read_on_scroll INTEGER NOT NULL DEFAULT 1
      );

      INSERT INTO folders (id, user_id, parent_id, name, position, created_at, updated_at)
      SELECT id, 1, parent_id, name, position, created_at, updated_at FROM folders_v2;

      INSERT INTO feeds (
        id, user_id, folder_id, title, feed_url, site_url, paused, refreshing, etag,
        last_modified, last_attempt_at, last_success_at, last_http_status, last_error,
        next_poll_at, created_at, updated_at
      )
      SELECT id, 1, folder_id, title, feed_url, site_url, paused, refreshing, etag,
             last_modified, last_attempt_at, last_success_at, last_http_status, last_error,
             next_poll_at, created_at, updated_at
      FROM feeds_v2;

      INSERT INTO articles (
        id, feed_id, external_id, title, url, author, published_at, discovered_at, summary,
        feed_content_html, content_html, content_source, extraction_status, extraction_error,
        is_read, is_starred, image_url
      )
      SELECT id, feed_id, external_id, title, url, author, published_at, discovered_at, summary,
             feed_content_html, content_html, content_source, extraction_status, extraction_error,
             is_read, is_starred, image_url
      FROM articles_v2;

      INSERT INTO rules (
        id, user_id, name, feed_id, folder_id, field, pattern, action, enabled,
        matched_count, created_at, updated_at
      )
      SELECT id, 1, name, feed_id, folder_id, field, pattern, action, enabled,
             matched_count, created_at, updated_at
      FROM rules_v2;

      INSERT INTO article_rule_matches (article_id, rule_id)
      SELECT article_id, rule_id FROM article_rule_matches_v2;

      INSERT INTO settings (
        user_id, poll_interval_minutes, single_key_shortcuts, mark_read_on_scroll
      )
      SELECT 1, poll_interval_minutes, single_key_shortcuts, mark_read_on_scroll FROM settings_v2;

      DROP TABLE article_rule_matches_v2;
      DROP TABLE rules_v2;
      DROP TABLE articles_v2;
      DROP TABLE feeds_v2;
      DROP TABLE folders_v2;
      DROP TABLE settings_v2;

      CREATE INDEX sessions_user_id_idx ON sessions(user_id);
      CREATE INDEX sessions_expires_at_idx ON sessions(expires_at);
      CREATE INDEX folders_user_id_idx ON folders(user_id);
      CREATE INDEX articles_feed_id_idx ON articles(feed_id);
      CREATE INDEX articles_read_idx ON articles(is_read);
      CREATE INDEX articles_starred_idx ON articles(is_starred);
      CREATE INDEX articles_published_idx ON articles(published_at DESC);
      CREATE INDEX feeds_user_id_idx ON feeds(user_id);
      CREATE INDEX feeds_folder_id_idx ON feeds(folder_id);
      CREATE INDEX rules_user_id_idx ON rules(user_id);
      CREATE INDEX rules_feed_id_idx ON rules(feed_id);
      CREATE INDEX rules_folder_id_idx ON rules(folder_id);
    `,
    },
    {
        version: 4,
        foreignKeysOff: true,
        sql: `
      ALTER TABLE article_rule_matches RENAME TO article_rule_matches_v3;
      ALTER TABLE rules RENAME TO rules_v3;

      DROP INDEX IF EXISTS rules_user_id_idx;
      DROP INDEX IF EXISTS rules_feed_id_idx;
      DROP INDEX IF EXISTS rules_folder_id_idx;

      CREATE TABLE rules (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
        folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
        field TEXT NOT NULL
          CHECK(field IN ('title', 'author', 'summary', 'content', 'media', 'any')),
        pattern TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('hide', 'mark_read')),
        enabled INTEGER NOT NULL DEFAULT 1,
        matched_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE article_rule_matches (
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
        PRIMARY KEY(article_id, rule_id)
      );

      INSERT INTO rules (
        id, user_id, name, feed_id, folder_id, field, pattern, action, enabled,
        matched_count, created_at, updated_at
      )
      SELECT id, user_id, name, feed_id, folder_id, field, pattern, action, enabled,
             matched_count, created_at, updated_at
      FROM rules_v3;

      INSERT INTO article_rule_matches (article_id, rule_id)
      SELECT article_id, rule_id FROM article_rule_matches_v3;

      DROP TABLE article_rule_matches_v3;
      DROP TABLE rules_v3;

      CREATE INDEX rules_user_id_idx ON rules(user_id);
      CREATE INDEX rules_feed_id_idx ON rules(feed_id);
      CREATE INDEX rules_folder_id_idx ON rules(folder_id);

      ALTER TABLE articles ADD COLUMN media_json TEXT;
    `,
        after: (database) => {
            const rows = database
                .prepare("SELECT id, url FROM articles WHERE url IS NOT NULL")
                .all() as Array<{ id: number; url: string }>;
            const update = database.prepare(
                `UPDATE articles
         SET media_json = ?, image_url = COALESCE(image_url, ?), content_html = NULL,
             content_source = NULL, extraction_status = 'feed', extraction_error = NULL
         WHERE id = ?`,
            );
            for (const row of rows) {
                const media = youtubeMediaFromUrl(row.url);
                if (media) {
                    update.run(
                        JSON.stringify(media),
                        media.thumbnailUrl,
                        row.id,
                    );
                }
            }
        },
    },
    {
        version: 5,
        foreignKeysOff: true,
        sql: `
      ALTER TABLE article_rule_matches RENAME TO article_rule_matches_v4;
      ALTER TABLE rules RENAME TO rules_v4;

      DROP INDEX IF EXISTS rules_user_id_idx;
      DROP INDEX IF EXISTS rules_feed_id_idx;
      DROP INDEX IF EXISTS rules_folder_id_idx;

      CREATE TABLE rules (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
        folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
        conditions_json TEXT NOT NULL
          CHECK(json_valid(conditions_json) AND json_array_length(conditions_json) > 0),
        condition_operator TEXT NOT NULL CHECK(condition_operator IN ('and', 'or')),
        action TEXT NOT NULL CHECK(action IN ('hide', 'keep', 'mark_read')),
        enabled INTEGER NOT NULL DEFAULT 1,
        matched_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE article_rule_matches (
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
        PRIMARY KEY(article_id, rule_id)
      );

      INSERT INTO rules (
        id, user_id, name, feed_id, folder_id, conditions_json, condition_operator, action,
        enabled, matched_count, created_at, updated_at
      )
      SELECT id, user_id, name, feed_id, folder_id,
             json_array(json_object('field', field, 'pattern', pattern)), 'and', action,
             enabled, matched_count, created_at, updated_at
      FROM rules_v4;

      INSERT INTO article_rule_matches (article_id, rule_id)
      SELECT article_id, rule_id FROM article_rule_matches_v4;

      DROP TABLE article_rule_matches_v4;
      DROP TABLE rules_v4;

      CREATE INDEX rules_user_id_idx ON rules(user_id);
      CREATE INDEX rules_feed_id_idx ON rules(feed_id);
      CREATE INDEX rules_folder_id_idx ON rules(folder_id);
    `,
    },
];
