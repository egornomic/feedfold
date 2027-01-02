import type Sqlite from "better-sqlite3";
import { JSDOM } from "jsdom";
import { WEB_FEED_POLL_INTERVAL_MINUTES } from "../../shared/feed-options.js";
import { cleanArticleHtml } from "../content/html.js";
import { serializeFragment } from "../content/text.js";
import type { XMirrors } from "../content/x-mirrors.js";
import {
    addFactcheck,
    addPromptSettings,
    updateAnthropic,
    updateDefaultPrompts,
    updateGemini,
} from "./ai-settings.js";
import type { Migration } from "./migration.js";

const articleColumns = ["feed_content_html", "content_html"] as const;

// Work in primary-key order. A library can contain many megabytes of text,
// and we must finish reading each batch before updating its rows.
function rewriteArticleHtml(
    database: Sqlite.Database,
    column: (typeof articleColumns)[number],
    condition: string,
    rewrite: (html: string, url?: string) => string,
) {
    const select = database.prepare<
        [number],
        { id: number; html: string; url: string | null }
    >(
        `SELECT id, url, ${column} AS html
           FROM articles WHERE id > ? AND (${condition})
           ORDER BY id LIMIT 50`,
    );
    const update = database.prepare(
        `UPDATE articles SET ${column} = ? WHERE id = ?`,
    );
    let lastId = 0;
    while (true) {
        const rows = select.all(lastId);
        if (!rows.length) {
            return;
        }
        for (const row of rows) {
            const html = rewrite(row.html, row.url ?? undefined);
            if (html !== row.html) {
                update.run(html, row.id);
            }
            lastId = row.id;
        }
    }
}

function cleanStructuredArticles(...tags: ("blockquote" | "table")[]) {
    return (database: Sqlite.Database, xMirrors: XMirrors) => {
        for (const column of articleColumns) {
            const condition = tags
                .map((tag) => `${column} LIKE '%<${tag}%'`)
                .join(" OR ");
            rewriteArticleHtml(database, column, condition, (html, url) =>
                cleanArticleHtml(html, url, xMirrors),
            );
        }
    };
}

function removeStoredSrcsetsWithFallback(html: string): string {
    if (!/\bsrcset\s*=/i.test(html)) {
        return html;
    }

    const fragment = JSDOM.fragment(html);
    let changed = false;
    for (const image of fragment.querySelectorAll("img[src][srcset]")) {
        image.removeAttribute("srcset");
        changed = true;
    }
    for (const picture of fragment.querySelectorAll("picture")) {
        if (!picture.querySelector("img[src]")) {
            continue;
        }
        for (const source of picture.querySelectorAll("source[srcset]")) {
            source.remove();
            changed = true;
        }
    }

    if (!changed) {
        return html;
    }
    return serializeFragment(fragment);
}

function removeTelegramFeedImages(html: string): string {
    if (!/<img\b/i.test(html)) {
        return html;
    }
    const fragment = JSDOM.fragment(html);
    for (const image of fragment.querySelectorAll("img")) {
        image.remove();
    }
    return serializeFragment(fragment);
}

export const reader: Migration[] = [
    {
        version: 6,
        sql: `
      UPDATE articles
      SET content_html = CASE
            WHEN content_source = 'article' AND content_html IS NOT NULL THEN content_html
            ELSE NULL
          END,
          content_source = CASE
            WHEN content_source = 'article' AND content_html IS NOT NULL THEN 'article'
            ELSE NULL
          END,
          extraction_status = CASE
            WHEN content_source = 'article' AND content_html IS NOT NULL THEN 'complete'
            ELSE 'feed'
          END,
          extraction_error = NULL;
    `,
        after: (database, xMirrors) =>
            rewriteArticleHtml(
                database,
                "feed_content_html",
                "feed_content_html IS NOT NULL",
                (html, url) => cleanArticleHtml(html, url, xMirrors),
            ),
    },
    {
        version: 7,
        after: cleanStructuredArticles("blockquote", "table"),
    },
    {
        version: 8,
        after: cleanStructuredArticles("blockquote"),
    },
    {
        version: 9,
        after: (database) => {
            for (const column of articleColumns) {
                rewriteArticleHtml(
                    database,
                    column,
                    `${column} LIKE '%srcset=%'`,
                    removeStoredSrcsetsWithFallback,
                );
            }
        },
    },
    {
        version: 10,
        after: cleanStructuredArticles("blockquote"),
    },
    {
        version: 11,
        sql: `
      ALTER TABLE articles ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1;

      CREATE TABLE ai_credentials (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        encrypted_api_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, provider)
      );

      CREATE TABLE ai_feature_settings (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        feature TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, feature)
      );

      CREATE TABLE article_ai_summaries (
        article_id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
        source_revision INTEGER NOT NULL,
        prompt_version INTEGER NOT NULL,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('full', 'feed', 'excerpt')),
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        summary_text TEXT NOT NULL,
        input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens >= 0),
        output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens >= 0),
        generated_at TEXT NOT NULL
      );
    `,
    },
    {
        version: 12,
        sql: `
      UPDATE articles
      SET title = '', content_revision = content_revision + 1
      WHERE title <> ''
        AND feed_id IN (
          SELECT id FROM feeds
          WHERE lower(feed_url) LIKE 'https://nitter.net/%'
             OR lower(feed_url) LIKE 'http://nitter.net/%'
             OR lower(feed_url) LIKE 'https://t.me/%'
             OR lower(feed_url) LIKE 'http://t.me/%'
        );

      UPDATE feeds
      SET etag = NULL, last_modified = NULL, next_poll_at = NULL
      WHERE lower(feed_url) LIKE 'https://nitter.net/%'
         OR lower(feed_url) LIKE 'http://nitter.net/%'
         OR lower(feed_url) LIKE 'https://t.me/%'
         OR lower(feed_url) LIKE 'http://t.me/%';
    `,
    },
    {
        version: 13,
        sql: `
      ALTER TABLE folders ADD COLUMN sort_direction TEXT NOT NULL DEFAULT 'newest'
        CHECK(sort_direction IN ('newest', 'oldest'));
    `,
    },
    {
        version: 14,
        sql: `
      ALTER TABLE settings ADD COLUMN translation_language TEXT NOT NULL DEFAULT 'English';

      CREATE TABLE article_ai_translations (
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        target_language TEXT NOT NULL COLLATE NOCASE,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('full', 'feed', 'excerpt')),
        source_revision INTEGER NOT NULL,
        prompt_version INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        translation_text TEXT NOT NULL,
        input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens >= 0),
        output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens >= 0),
        generated_at TEXT NOT NULL,
        PRIMARY KEY(article_id, target_language, source_kind)
      );
    `,
    },
    {
        version: 15,
        sql: `
      ALTER TABLE article_ai_translations RENAME COLUMN translation_text TO translation_html;
      DELETE FROM article_ai_translations;
    `,
    },
    {
        version: 16,
        sql: addPromptSettings,
    },
    {
        version: 17,
        sql: `
      ALTER TABLE settings ADD COLUMN duplicate_article_window_days INTEGER NOT NULL DEFAULT 7
        CHECK(duplicate_article_window_days IN (1, 7, 30));

      CREATE INDEX articles_url_discovered_idx
        ON articles(url, discovered_at) WHERE url IS NOT NULL;
      CREATE INDEX articles_title_discovered_idx
        ON articles(title, discovered_at) WHERE title <> '';
    `,
    },
    {
        version: 18,
        sql: `
      ALTER TABLE settings ADD COLUMN custom_prompts_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE article_ai_summaries ADD COLUMN prompt_id TEXT;
    `,
    },
    {
        version: 19,
        sql: `
      ALTER TABLE feeds ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'published'
        CHECK(source_kind IN ('published', 'web'));
      ALTER TABLE feeds ADD COLUMN health_status TEXT NOT NULL DEFAULT 'healthy'
        CHECK(health_status IN ('healthy', 'failing', 'needs_attention'));
      ALTER TABLE feeds ADD COLUMN last_error_kind TEXT
        CHECK(last_error_kind IS NULL OR last_error_kind IN (
          'network', 'http', 'timeout', 'parse', 'inaccessible', 'access_blocked',
          'javascript_timeout', 'unsupported_content', 'selection_broken'
        ));

      UPDATE feeds
      SET health_status = 'failing',
          last_error_kind = CASE WHEN last_http_status IS NULL THEN 'network' ELSE 'http' END
      WHERE last_error IS NOT NULL;

      CREATE TABLE web_feed_configs (
        feed_id INTEGER PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE,
        config_json TEXT NOT NULL CHECK(json_valid(config_json)),
        selection_revision INTEGER NOT NULL DEFAULT 1 CHECK(selection_revision > 0),
        last_match_count INTEGER NOT NULL CHECK(last_match_count >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
    },
    {
        version: 20,
        sql: `
      UPDATE feeds
      SET next_poll_at = strftime(
        '%Y-%m-%dT%H:%M:%fZ',
        COALESCE(last_attempt_at, created_at),
        '+${WEB_FEED_POLL_INTERVAL_MINUTES} minutes'
      )
      WHERE source_kind = 'web';
    `,
    },
    {
        version: 21,
        after: (database) =>
            rewriteArticleHtml(
                database,
                "feed_content_html",
                `feed_content_html LIKE '%<img%'
             AND (lower(url) LIKE 'https://t.me/%' OR lower(url) LIKE 'http://t.me/%')`,
                removeTelegramFeedImages,
            ),
    },
    {
        version: 22,
        sql: updateDefaultPrompts,
    },
    {
        version: 23,
        sql: `
      UPDATE ai_feature_settings
      SET model = 'gemini-3.5-flash-lite', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE provider = 'gemini' AND model = 'gemini-3.1-flash-lite';

      DELETE FROM article_ai_summaries;
    `,
    },
    {
        version: 24,
        sql: updateGemini,
    },
    {
        version: 25,
        sql: addFactcheck,
    },
    {
        version: 26,
        sql: updateAnthropic,
    },
    {
        version: 27,
        sql: `
      ALTER TABLE settings ADD COLUMN show_youtube_descriptions INTEGER NOT NULL DEFAULT 0;
    `,
    },
    {
        version: 28,
        sql: `
      CREATE TABLE ignored_feed_articles (
        feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        PRIMARY KEY(feed_id, external_id)
      );
    `,
    },
    {
        version: 29,
        sql: `
      UPDATE web_feed_configs
      SET config_json = json_remove(config_json, '$.minimumItemCount');
    `,
    },
    {
        version: 30,
        sql: `
      UPDATE settings
      SET poll_interval_minutes = CASE
        WHEN poll_interval_minutes <= 5 THEN 5
        WHEN poll_interval_minutes <= 10 THEN 10
        WHEN poll_interval_minutes <= 20 THEN 20
        WHEN poll_interval_minutes <= 30 THEN 30
        ELSE 60
      END;

      ALTER TABLE feeds ADD COLUMN poll_interval_minutes INTEGER NOT NULL DEFAULT 60
        CHECK(poll_interval_minutes IN (5, 10, 20, 30, 60));
      ALTER TABLE feeds ADD COLUMN activity_rate_per_hour REAL
        CHECK(activity_rate_per_hour IS NULL OR activity_rate_per_hour >= 0);
      ALTER TABLE feeds ADD COLUMN last_scheduled_observation_at TEXT;

      UPDATE feeds
      SET poll_interval_minutes = CASE
            WHEN source_kind = 'web' THEN 60
            ELSE (SELECT settings.poll_interval_minutes
                  FROM settings
                  WHERE settings.user_id = feeds.user_id)
          END,
          next_poll_at = strftime(
            '%Y-%m-%dT%H:%M:%fZ',
            COALESCE(last_attempt_at, last_success_at, created_at),
            CASE
              WHEN source_kind = 'web' THEN '+60 minutes'
              ELSE '+' || (SELECT settings.poll_interval_minutes
                            FROM settings
                            WHERE settings.user_id = feeds.user_id) || ' minutes'
            END
          );
    `,
    },
    {
        version: 31,
        sql: `
      ALTER TABLE articles ADD COLUMN starred_at TEXT;
      UPDATE articles SET starred_at = discovered_at WHERE is_starred = 1;

      DROP INDEX articles_starred_idx;
      CREATE INDEX articles_starred_at_idx ON articles(is_starred, starred_at DESC);
    `,
    },
    {
        version: 32,
        after: cleanStructuredArticles("blockquote"),
    },
    {
        version: 33,
        after: cleanStructuredArticles("blockquote"),
    },
    {
        version: 34,
        after: cleanStructuredArticles("blockquote"),
    },
    {
        version: 35,
        sql: `
      ALTER TABLE users ADD COLUMN webauthn_user_id BLOB;
      UPDATE users SET webauthn_user_id = randomblob(32);
      CREATE UNIQUE INDEX users_webauthn_user_id_idx ON users(webauthn_user_id);

      ALTER TABLE sessions ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT '';
      UPDATE sessions SET last_seen_at = created_at;

      CREATE TABLE passkeys (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        public_key BLOB NOT NULL,
        counter INTEGER NOT NULL,
        device_type TEXT NOT NULL,
        backed_up INTEGER NOT NULL,
        transports_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );

      CREATE INDEX passkeys_user_id_idx ON passkeys(user_id);

      CREATE TABLE auth_challenges (
        id_hash TEXT PRIMARY KEY,
        challenge TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('passkey-registration', 'passkey-authentication')),
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        origin TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX auth_challenges_expires_at_idx ON auth_challenges(expires_at);
    `,
    },
    {
        version: 36,
        sql: `
      ALTER TABLE passkeys ADD COLUMN name TEXT NOT NULL DEFAULT 'Passkey';
      UPDATE passkeys
      SET name = CASE backed_up WHEN 1 THEN 'Synced passkey' ELSE 'Device passkey' END;
    `,
    },
];
