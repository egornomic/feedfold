import { xTimeline } from "../../shared/x.js";
import { xContentHtml } from "../features/feeds/x/post.js";
import {
    addFactcheck,
    updateAnthropic,
    updateDefaultPrompts,
    updateGemini,
} from "./ai-settings.js";
import type { Migration } from "./migration.js";

export const sharedSources: Migration[] = [
    {
        version: 37,
        foreignKeysOff: true,
        sql: `
      ALTER TABLE feeds RENAME TO feeds_account_owned;
      ALTER TABLE articles RENAME TO articles_account_owned;
      ALTER TABLE rules RENAME TO rules_account_owned;
      ALTER TABLE article_rule_matches RENAME TO article_rule_matches_account_owned;
      ALTER TABLE article_ai_summaries RENAME TO article_ai_summaries_account_owned;
      ALTER TABLE article_ai_translations RENAME TO article_ai_translations_account_owned;
      ALTER TABLE web_feed_configs RENAME TO web_feed_configs_account_owned;
      ALTER TABLE ignored_feed_articles RENAME TO ignored_feed_articles_account_owned;

      DROP INDEX IF EXISTS articles_feed_id_idx;
      DROP INDEX IF EXISTS articles_read_idx;
      DROP INDEX IF EXISTS articles_published_idx;
      DROP INDEX IF EXISTS articles_url_discovered_idx;
      DROP INDEX IF EXISTS articles_title_discovered_idx;
      DROP INDEX IF EXISTS articles_starred_at_idx;
      DROP INDEX IF EXISTS feeds_user_id_idx;
      DROP INDEX IF EXISTS feeds_folder_id_idx;
      DROP INDEX IF EXISTS rules_user_id_idx;
      DROP INDEX IF EXISTS rules_feed_id_idx;
      DROP INDEX IF EXISTS rules_folder_id_idx;

      CREATE TABLE feed_sources (
        id INTEGER PRIMARY KEY,
        feed_url TEXT NOT NULL,
        site_url TEXT,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('published', 'web')),
        source_config_key TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL,
        refreshing INTEGER NOT NULL DEFAULT 0,
        etag TEXT,
        last_modified TEXT,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_http_status INTEGER,
        last_error TEXT,
        next_poll_at TEXT,
        health_status TEXT NOT NULL DEFAULT 'healthy'
          CHECK(health_status IN ('healthy', 'failing', 'needs_attention')),
        last_error_kind TEXT
          CHECK(last_error_kind IS NULL OR last_error_kind IN (
            'network', 'http', 'timeout', 'parse', 'inaccessible', 'access_blocked',
            'javascript_timeout', 'unsupported_content', 'selection_broken'
          )),
        poll_interval_minutes INTEGER NOT NULL DEFAULT 60
          CHECK(poll_interval_minutes IN (5, 10, 20, 30, 60)),
        activity_rate_per_hour REAL
          CHECK(activity_rate_per_hour IS NULL OR activity_rate_per_hour >= 0),
        last_scheduled_observation_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(source_kind, feed_url, source_config_key)
      );

      CREATE TABLE source_web_feed_configs (
        source_id INTEGER PRIMARY KEY REFERENCES feed_sources(id) ON DELETE CASCADE,
        config_json TEXT NOT NULL CHECK(json_valid(config_json)),
        selection_revision INTEGER NOT NULL DEFAULT 1 CHECK(selection_revision > 0),
        last_match_count INTEGER NOT NULL CHECK(last_match_count >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TEMP TABLE feed_source_map (
        feed_id INTEGER PRIMARY KEY,
        source_id INTEGER NOT NULL
      );

      INSERT INTO feed_source_map (feed_id, source_id)
      SELECT feed.id,
             (
               SELECT MIN(candidate.id)
               FROM feeds_account_owned candidate
               LEFT JOIN web_feed_configs_account_owned candidate_config
                 ON candidate_config.feed_id = candidate.id
               WHERE candidate.source_kind = feed.source_kind
                 AND candidate.feed_url = feed.feed_url
                 AND COALESCE(candidate_config.config_json, '') = COALESCE(config.config_json, '')
             )
      FROM feeds_account_owned feed
      LEFT JOIN web_feed_configs_account_owned config ON config.feed_id = feed.id;

      INSERT INTO feed_sources (
        id, feed_url, site_url, source_kind, source_config_key, title, refreshing,
        etag, last_modified, last_attempt_at, last_success_at, last_http_status,
        last_error, next_poll_at, health_status, last_error_kind, poll_interval_minutes,
        activity_rate_per_hour, last_scheduled_observation_at, created_at, updated_at
      )
      SELECT feed.id, feed.feed_url, feed.site_url, feed.source_kind,
             COALESCE(config.config_json, ''), feed.title, feed.refreshing,
             feed.etag, feed.last_modified, feed.last_attempt_at, feed.last_success_at,
             feed.last_http_status, feed.last_error, feed.next_poll_at, feed.health_status,
             feed.last_error_kind, feed.poll_interval_minutes, feed.activity_rate_per_hour,
             feed.last_scheduled_observation_at, feed.created_at, feed.updated_at
      FROM feeds_account_owned feed
      JOIN feed_source_map map ON map.feed_id = feed.id AND map.source_id = feed.id
      LEFT JOIN web_feed_configs_account_owned config ON config.feed_id = feed.id;

      INSERT INTO source_web_feed_configs (
        source_id, config_json, selection_revision, last_match_count, created_at, updated_at
      )
      SELECT map.source_id, config.config_json, config.selection_revision,
             config.last_match_count, config.created_at, config.updated_at
      FROM web_feed_configs_account_owned config
      JOIN feed_source_map map ON map.feed_id = config.feed_id
      WHERE map.feed_id = map.source_id;

      CREATE TABLE feeds (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
        folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        paused INTEGER NOT NULL DEFAULT 0,
        initialized_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, source_id)
      );

      INSERT INTO feeds (
        id, user_id, source_id, folder_id, title, paused, initialized_at, created_at, updated_at
      )
      SELECT old.id, old.user_id, map.source_id, old.folder_id, old.title, old.paused,
             old.last_success_at, old.created_at, old.updated_at
      FROM feeds_account_owned old
      JOIN feed_source_map map ON map.feed_id = old.id;

      CREATE TABLE articles (
        id INTEGER PRIMARY KEY,
        source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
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
        image_url TEXT,
        media_json TEXT,
        content_revision INTEGER NOT NULL DEFAULT 1,
        UNIQUE(source_id, external_id)
      );

      CREATE TEMP TABLE article_source_map (
        old_article_id INTEGER PRIMARY KEY,
        article_id INTEGER NOT NULL,
        feed_id INTEGER NOT NULL
      );

      INSERT INTO article_source_map (old_article_id, article_id, feed_id)
      SELECT old.id,
             (
               SELECT candidate.id
               FROM articles_account_owned candidate
               JOIN feed_source_map candidate_map ON candidate_map.feed_id = candidate.feed_id
               WHERE candidate_map.source_id = source_map.source_id
                 AND candidate.external_id = old.external_id
               ORDER BY candidate.content_html IS NOT NULL DESC,
                        candidate.extraction_status = 'complete' DESC,
                        candidate.content_revision DESC,
                        candidate.id
               LIMIT 1
             ),
             old.feed_id
      FROM articles_account_owned old
      JOIN feed_source_map source_map ON source_map.feed_id = old.feed_id;

      INSERT INTO articles (
        id, source_id, external_id, title, url, author, published_at, discovered_at, summary,
        feed_content_html, content_html, content_source, extraction_status, extraction_error,
        image_url, media_json, content_revision
      )
      SELECT old.id, source_map.source_id, old.external_id, old.title, old.url, old.author,
             old.published_at, old.discovered_at, old.summary, old.feed_content_html,
             old.content_html, old.content_source, old.extraction_status, old.extraction_error,
             old.image_url, old.media_json, old.content_revision
      FROM articles_account_owned old
      JOIN article_source_map article_map ON article_map.old_article_id = old.id
                                           AND article_map.article_id = old.id
      JOIN feed_source_map source_map ON source_map.feed_id = old.feed_id;

      CREATE TABLE feed_articles (
        feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        delivered_at TEXT NOT NULL,
        is_read INTEGER NOT NULL DEFAULT 0,
        is_starred INTEGER NOT NULL DEFAULT 0,
        starred_at TEXT,
        PRIMARY KEY(feed_id, article_id)
      );

      INSERT INTO feed_articles (
        feed_id, article_id, delivered_at, is_read, is_starred, starred_at
      )
      SELECT map.feed_id, map.article_id, old.discovered_at,
             old.is_read, old.is_starred, old.starred_at
      FROM articles_account_owned old
      JOIN article_source_map map ON map.old_article_id = old.id;

      CREATE TABLE ignored_feed_articles (
        feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        PRIMARY KEY(feed_id, external_id)
      );

      INSERT INTO ignored_feed_articles (feed_id, external_id)
      SELECT feed_id, external_id FROM ignored_feed_articles_account_owned;

      CREATE TABLE rules (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
        folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
        conditions_json TEXT NOT NULL CHECK(json_valid(conditions_json)),
        condition_operator TEXT NOT NULL CHECK(condition_operator IN ('and', 'or')),
        action TEXT NOT NULL CHECK(action IN ('hide', 'mark_read', 'keep')),
        enabled INTEGER NOT NULL DEFAULT 1,
        matched_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO rules SELECT * FROM rules_account_owned;

      CREATE TABLE article_rule_matches (
        feed_id INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
        PRIMARY KEY(feed_id, article_id, rule_id)
      );

      INSERT OR IGNORE INTO article_rule_matches (feed_id, article_id, rule_id)
      SELECT map.feed_id, map.article_id, old.rule_id
      FROM article_rule_matches_account_owned old
      JOIN article_source_map map ON map.old_article_id = old.article_id;

      CREATE TABLE article_ai_summaries (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        source_revision INTEGER NOT NULL,
        prompt_version INTEGER NOT NULL,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('full', 'feed', 'excerpt')),
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        summary_text TEXT NOT NULL,
        input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens >= 0),
        output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens >= 0),
        generated_at TEXT NOT NULL,
        prompt_id TEXT,
        PRIMARY KEY(user_id, article_id)
      );

      INSERT OR REPLACE INTO article_ai_summaries (
        user_id, article_id, source_revision, prompt_version, source_kind, provider, model,
        summary_text, input_tokens, output_tokens, generated_at, prompt_id
      )
      SELECT old_feed.user_id, map.article_id, summary.source_revision,
             summary.prompt_version, summary.source_kind, summary.provider, summary.model,
             summary.summary_text, summary.input_tokens, summary.output_tokens,
             summary.generated_at, summary.prompt_id
      FROM article_ai_summaries_account_owned summary
      JOIN article_source_map map ON map.old_article_id = summary.article_id
      JOIN feeds_account_owned old_feed ON old_feed.id = map.feed_id;

      CREATE TABLE article_ai_translations (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        target_language TEXT NOT NULL COLLATE NOCASE,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('full', 'feed', 'excerpt')),
        source_revision INTEGER NOT NULL,
        prompt_version INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        translation_html TEXT NOT NULL,
        input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens >= 0),
        output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens >= 0),
        generated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, article_id, target_language, source_kind)
      );

      INSERT OR REPLACE INTO article_ai_translations (
        user_id, article_id, target_language, source_kind, source_revision, prompt_version,
        provider, model, translation_html, input_tokens, output_tokens, generated_at
      )
      SELECT old_feed.user_id, map.article_id, translation.target_language,
             translation.source_kind, translation.source_revision, translation.prompt_version,
             translation.provider, translation.model, translation.translation_html,
             translation.input_tokens, translation.output_tokens, translation.generated_at
      FROM article_ai_translations_account_owned translation
      JOIN article_source_map map ON map.old_article_id = translation.article_id
      JOIN feeds_account_owned old_feed ON old_feed.id = map.feed_id;

      DROP TABLE article_rule_matches_account_owned;
      DROP TABLE rules_account_owned;
      DROP TABLE article_ai_summaries_account_owned;
      DROP TABLE article_ai_translations_account_owned;
      DROP TABLE ignored_feed_articles_account_owned;
      DROP TABLE web_feed_configs_account_owned;
      DROP TABLE articles_account_owned;
      DROP TABLE feeds_account_owned;
      DROP TABLE article_source_map;
      DROP TABLE feed_source_map;

      CREATE INDEX feed_sources_due_idx ON feed_sources(next_poll_at) WHERE refreshing = 0;
      CREATE INDEX feeds_user_id_idx ON feeds(user_id);
      CREATE INDEX feeds_source_id_idx ON feeds(source_id);
      CREATE INDEX feeds_folder_id_idx ON feeds(folder_id);
      CREATE INDEX articles_source_id_idx ON articles(source_id);
      CREATE INDEX articles_published_idx ON articles(published_at DESC);
      CREATE INDEX articles_url_discovered_idx
        ON articles(url, discovered_at) WHERE url IS NOT NULL;
      CREATE INDEX articles_title_discovered_idx
        ON articles(title, discovered_at) WHERE title <> '';
      CREATE INDEX feed_articles_article_id_idx ON feed_articles(article_id);
      CREATE INDEX feed_articles_read_idx ON feed_articles(feed_id, is_read);
      CREATE INDEX feed_articles_starred_at_idx
        ON feed_articles(feed_id, is_starred, starred_at DESC);
      CREATE INDEX rules_user_id_idx ON rules(user_id);
      CREATE INDEX rules_feed_id_idx ON rules(feed_id);
      CREATE INDEX rules_folder_id_idx ON rules(folder_id);
    `,
    },
    {
        version: 38,
        sql: `
      UPDATE source_web_feed_configs
      SET config_json = json_remove(config_json, '$.minimumItemCount');

      ${updateDefaultPrompts}

      ${updateGemini}

      ${addFactcheck}

      ${updateAnthropic}
    `,
    },
    {
        version: 39,
        sql: `
      ALTER TABLE users ADD COLUMN last_active_at TEXT NOT NULL DEFAULT '';
      UPDATE users SET last_active_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
    `,
    },
    {
        version: 40,
        sql: `
      ALTER TABLE users ADD COLUMN public_id TEXT;
      ALTER TABLE users ADD COLUMN has_password INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE users ADD COLUMN password_enrolled_at TEXT;
      UPDATE users
      SET public_id = lower(hex(randomblob(16))), password_enrolled_at = created_at;
      CREATE UNIQUE INDEX users_public_id_idx ON users(public_id);

      ALTER TABLE sessions ADD COLUMN recent_auth_at TEXT;
      UPDATE sessions SET recent_auth_at = created_at;

      DROP TABLE auth_challenges;
      CREATE TABLE auth_challenges (
        id_hash TEXT PRIMARY KEY,
        challenge TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN (
          'passkey-registration', 'passkey-authentication', 'step-up-authentication'
        )),
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        session_hash TEXT,
        operation_id_hash TEXT,
        origin TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX auth_challenges_expires_at_idx ON auth_challenges(expires_at);

      CREATE TABLE pending_registrations (
        id_hash TEXT PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE,
        webauthn_user_id BLOB NOT NULL UNIQUE,
        challenge TEXT NOT NULL,
        origin TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX pending_registrations_username_idx
      ON pending_registrations(username COLLATE NOCASE);
      CREATE INDEX pending_registrations_expires_at_idx
      ON pending_registrations(expires_at);

      CREATE TABLE auth_operations (
        id_hash TEXT PRIMARY KEY,
        session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        password_enrolled_at TEXT,
        passkey_ids_json TEXT NOT NULL CHECK(json_valid(passkey_ids_json)),
        expires_at TEXT NOT NULL
      );
      CREATE INDEX auth_operations_expires_at_idx ON auth_operations(expires_at);

      CREATE TABLE auth_rate_limits (
        key_hash TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      );
      CREATE INDEX auth_rate_limits_reset_at_idx ON auth_rate_limits(reset_at);

      CREATE TABLE auth_secrets (
        name TEXT PRIMARY KEY,
        value BLOB NOT NULL
      );
      INSERT INTO auth_secrets (name, value) VALUES ('limiter-hmac', randomblob(32));
    `,
    },
    {
        version: 41,
        sql: `
      CREATE TABLE quota_daily_usage (
        scope TEXT NOT NULL,
        resource TEXT NOT NULL,
        day TEXT NOT NULL,
        count INTEGER NOT NULL CHECK(count >= 0),
        PRIMARY KEY(scope, resource, day)
      );

      CREATE TABLE quota_leases (
        id TEXT PRIMARY KEY,
        resource TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX quota_leases_resource_expiry_idx
        ON quota_leases(resource, expires_at);
    `,
    },
    {
        version: 42,
        after(database, xMirrors) {
            const sources = database
                .prepare(`
        SELECT id, feed_url AS feedUrl, site_url AS siteUrl
        FROM feed_sources WHERE source_kind = 'published'
      `)
                .all() as Array<{
                id: number;
                feedUrl: string;
                siteUrl: string | null;
            }>;
            const updateSource = database.prepare(`
        UPDATE feed_sources SET feed_url = ?, site_url = ?, etag = NULL, last_modified = NULL,
          next_poll_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?
      `);
            const selectArticles = database.prepare(`
        SELECT id, url, image_url AS imageUrl,
               feed_content_html AS feedHtml, content_html AS contentHtml
        FROM articles WHERE source_id = ?
      `);
            const updateArticle = database.prepare(`
        UPDATE articles
        SET title = '', url = ?, image_url = ?, feed_content_html = ?, content_html = ?
        WHERE id = ?
      `);
            for (const source of sources) {
                const feedUrl = xTimeline(source.feedUrl)?.feedUrl;
                if (
                    !feedUrl ||
                    new URL(source.feedUrl).hostname !== "nitter.net"
                ) {
                    continue;
                }
                updateSource.run(
                    feedUrl,
                    xMirrors.resolve(source.siteUrl, source.feedUrl),
                    source.id,
                );
                const articles = selectArticles.all(source.id) as Array<{
                    id: number;
                    url: string | null;
                    imageUrl: string | null;
                    feedHtml: string | null;
                    contentHtml: string | null;
                }>;
                for (const article of articles) {
                    updateArticle.run(
                        xMirrors.resolve(article.url, source.feedUrl),
                        xMirrors.resolve(article.imageUrl, source.feedUrl),
                        xContentHtml(
                            article.feedHtml,
                            source.feedUrl,
                            xMirrors,
                        ),
                        xContentHtml(
                            article.contentHtml,
                            source.feedUrl,
                            xMirrors,
                        ),
                        article.id,
                    );
                }
            }
        },
    },
    {
        version: 43,
        after(database, xMirrors) {
            const articles = database
                .prepare(`
        SELECT articles.id, articles.image_url AS imageUrl,
          articles.feed_content_html AS feedHtml, articles.content_html AS contentHtml,
          feed_sources.feed_url AS feedUrl
        FROM articles JOIN feed_sources ON feed_sources.id = articles.source_id
        WHERE articles.image_url LIKE '%/pic/card_img%'
      `)
                .all() as Array<{
                id: number;
                imageUrl: string;
                feedHtml: string | null;
                contentHtml: string | null;
                feedUrl: string;
            }>;
            const update = database.prepare(`
        UPDATE articles SET image_url = ?, feed_content_html = ?, content_html = ? WHERE id = ?
      `);
            for (const article of articles) {
                if (!xTimeline(article.feedUrl)) {
                    continue;
                }
                update.run(
                    xMirrors.resolve(article.imageUrl, article.imageUrl),
                    xContentHtml(article.feedHtml, article.imageUrl, xMirrors),
                    xContentHtml(
                        article.contentHtml,
                        article.imageUrl,
                        xMirrors,
                    ),
                    article.id,
                );
            }
        },
    },
    {
        version: 44,
        after(database, xMirrors) {
            const articles = database
                .prepare(`
        SELECT id, url, feed_content_html AS feedHtml, content_html AS contentHtml
        FROM articles WHERE url LIKE 'https://x.com/%'
      `)
                .all() as Array<{
                id: number;
                url: string;
                feedHtml: string | null;
                contentHtml: string | null;
            }>;
            const update = database.prepare(`
        UPDATE articles SET feed_content_html = ?, content_html = ? WHERE id = ?
      `);
            for (const article of articles) {
                const feedHtml = xContentHtml(
                    article.feedHtml,
                    article.url,
                    xMirrors,
                );
                const contentHtml = xContentHtml(
                    article.contentHtml,
                    article.url,
                    xMirrors,
                );
                if (
                    feedHtml !== article.feedHtml ||
                    contentHtml !== article.contentHtml
                ) {
                    update.run(feedHtml, contentHtml, article.id);
                }
            }
        },
    },
    {
        version: 45,
        sql: `
      ALTER TABLE users ADD COLUMN unlimited_invites INTEGER NOT NULL DEFAULT 0
        CHECK (unlimited_invites IN (0, 1));
      CREATE TABLE invitations (
        id TEXT PRIMARY KEY,
        number INTEGER NOT NULL,
        code_hash TEXT NOT NULL UNIQUE,
        creator_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        redeemed_at TEXT,
        recipient_id TEXT
      );
      CREATE UNIQUE INDEX invitations_creator ON invitations(creator_id, number);
      ALTER TABLE pending_registrations ADD COLUMN invite_hash TEXT;
      DROP INDEX pending_registrations_username_idx;
    `,
    },
    {
        version: 46,
        sql: `
      ALTER TABLE ai_credentials RENAME TO previous_ai_credentials;
      CREATE TABLE ai_credentials (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        encrypted_api_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, device_id, provider)
      );
      INSERT INTO ai_credentials
        SELECT user_id, 'desktop', provider, encrypted_api_key, created_at, updated_at
        FROM previous_ai_credentials WHERE encrypted_api_key LIKE 'desktop-v1.%';
      DROP TABLE previous_ai_credentials;
    `,
    },
    {
        version: 47,
        sql: `
      ALTER TABLE rules DROP COLUMN matched_count;
      CREATE INDEX article_rule_matches_rule_id_idx ON article_rule_matches(rule_id);
    `,
    },
    {
        version: 48,
        sql: `
      ALTER TABLE users ADD COLUMN invitation_used INTEGER NOT NULL DEFAULT 0
        CHECK (invitation_used IN (0, 1));
      UPDATE users SET invitation_used = 1 WHERE public_id IN
        (SELECT creator_id FROM invitations WHERE redeemed_at IS NOT NULL);
      DELETE FROM invitations WHERE creator_id NOT IN (SELECT public_id FROM users)
        OR (recipient_id IS NOT NULL AND recipient_id NOT IN (SELECT public_id FROM users));
    `,
    },
    {
        version: 49,
        sql: `
      CREATE TABLE youtube_connections (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        channel_title TEXT NOT NULL,
        connected_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        refresh_token TEXT NOT NULL,
        last_sync_at TEXT,
        next_sync_at TEXT NOT NULL,
        last_attempt_at TEXT,
        error TEXT
      );
      CREATE TABLE youtube_feeds (
        user_id INTEGER NOT NULL REFERENCES youtube_connections(user_id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        feed_id INTEGER NOT NULL UNIQUE REFERENCES feeds(id) ON DELETE CASCADE,
        PRIMARY KEY (user_id, channel_id)
      );
      CREATE TABLE youtube_oauth_states (
        state_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
        verifier TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `,
    },
    {
        version: 50,
        sql:
            "ALTER TABLE youtube_oauth_states ADD COLUMN filter_shorts " +
            "INTEGER NOT NULL DEFAULT 0;",
    },
    {
        version: 51,
        sql:
            "ALTER TABLE youtube_connections ADD COLUMN shorts_rule_id " +
            "INTEGER REFERENCES rules(id) ON DELETE SET NULL;",
    },
    {
        version: 52,
        sql: `ALTER TABLE rules ADD COLUMN youtube_generated INTEGER NOT NULL DEFAULT 0;
      UPDATE rules SET youtube_generated = 1
      WHERE id IN (SELECT shorts_rule_id FROM youtube_connections WHERE shorts_rule_id IS NOT NULL);
      ALTER TABLE youtube_connections DROP COLUMN shorts_rule_id;`,
    },
];
