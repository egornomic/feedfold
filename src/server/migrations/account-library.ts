import { POSTING_GAP_LIMIT } from "../../shared/posting-frequency.js";

// A full response owns its ordered entries. A reader owns the history they
// received. Content is disposable only when neither relationship exists.
const releaseArticle = `
  WHEN NOT EXISTS (SELECT 1 FROM library_articles WHERE article_id = OLD.article_id)
  BEGIN
    DELETE FROM articles WHERE id = OLD.article_id
      AND NOT EXISTS (SELECT 1 FROM source_entries WHERE article_id = OLD.article_id);
    -- A snapshot can outlive every reader who asked for full text.
    UPDATE articles SET extraction_status = 'feed', extraction_worker = NULL
      WHERE id = OLD.article_id AND extraction_status IN ('pending', 'processing');
  END;
`;

const releaseSource = `
    DELETE FROM feed_sources WHERE id = OLD.source_id
      AND NOT EXISTS (SELECT 1 FROM feeds WHERE source_id = OLD.source_id)
      AND NOT EXISTS (SELECT 1 FROM articles WHERE source_id = OLD.source_id);
`;

// Paused subscriptions also need the complete response. After the last one
// leaves, a new subscription starts a different refresh, even for the same URL.
const endSubscription = `
    UPDATE feed_sources SET refresh_id = NULL, refresh_worker = NULL
      WHERE id = OLD.source_id;
    DELETE FROM source_snapshots WHERE source_id = OLD.source_id;
    ${releaseSource}
`;

// Each position must identify a distinct article from this publisher.
export const incompleteSnapshot = `CASE
    WHEN NOT json_valid(feed_sources.current_article_ids) THEN 1
    WHEN json_type(feed_sources.current_article_ids) <> 'array' THEN 1
    ELSE json_array_length(feed_sources.current_article_ids) <> (
      SELECT count(DISTINCT articles.id) FROM json_each(feed_sources.current_article_ids) AS entry
      CROSS JOIN articles ON articles.id = entry.value AND articles.source_id = feed_sources.id
      WHERE entry.type = 'integer'
    )
END`;

export const articleSearchTriggers = `
  CREATE TRIGGER articles_search_insert AFTER INSERT ON articles BEGIN
    INSERT INTO article_search(rowid, title, author, summary, feed_text, content_text)
      VALUES (NEW.id, NEW.title, NEW.author, NEW.summary,
              article_text(NEW.feed_content_html), article_text(NEW.content_html));
  END;
  CREATE TRIGGER articles_search_update
  AFTER UPDATE OF title, author, summary, feed_content_html, content_html ON articles
  WHEN NEW.title IS NOT OLD.title OR NEW.author IS NOT OLD.author OR NEW.summary IS NOT OLD.summary
    OR NEW.feed_content_html IS NOT OLD.feed_content_html OR NEW.content_html IS NOT OLD.content_html
  BEGIN
    UPDATE article_search SET title = NEW.title, author = NEW.author, summary = NEW.summary,
      feed_text = article_text(NEW.feed_content_html),
      content_text = article_text(NEW.content_html)
    WHERE rowid = NEW.id;
  END;
  CREATE TRIGGER articles_search_delete AFTER DELETE ON articles BEGIN
    DELETE FROM article_search WHERE rowid = OLD.id;
  END;
`;

export const accountLibrary = `
    DROP VIEW account_articles;
    DROP TRIGGER saved_article_read_state;

    -- Rebuild the six externally addressed integer keys. Copy the original
    -- IDs, including the high-water marks of records deleted before upgrade.
    CREATE TABLE new_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      webauthn_user_id BLOB UNIQUE,
      last_active_at TEXT NOT NULL DEFAULT '',
      public_id TEXT UNIQUE,
      has_password INTEGER NOT NULL DEFAULT 1,
      password_enrolled_at TEXT,
      unlimited_invites INTEGER NOT NULL DEFAULT 0 CHECK(unlimited_invites IN (0, 1)),
      invitation_used INTEGER NOT NULL DEFAULT 0 CHECK(invitation_used IN (0, 1))
    );
    INSERT INTO new_users SELECT id, username, password_hash, enabled, created_at, updated_at,
      webauthn_user_id, last_active_at, public_id, has_password, password_enrolled_at,
      unlimited_invites, invitation_used FROM users;
    DROP TABLE users;
    ALTER TABLE new_users RENAME TO users;

    CREATE TABLE new_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      parent_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ordering TEXT,
      sort_direction TEXT CHECK(sort_direction IN ('newest', 'oldest')),
      UNIQUE(user_id, id),
      FOREIGN KEY(user_id, parent_id) REFERENCES folders(user_id, id)
    );
    INSERT INTO new_folders SELECT id, user_id, parent_id, name, position, created_at, updated_at,
      ordering, sort_direction FROM folders;
    DROP TABLE folders;
    ALTER TABLE new_folders RENAME TO folders;

    CREATE TABLE background_workers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE source_snapshots (
      source_id INTEGER PRIMARY KEY REFERENCES feed_sources(id) ON DELETE CASCADE,
      etag TEXT
    );
    CREATE TABLE source_entries (
      article_id INTEGER PRIMARY KEY,
      source_id INTEGER NOT NULL REFERENCES source_snapshots(source_id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      FOREIGN KEY(source_id, article_id) REFERENCES articles(source_id, id) ON DELETE RESTRICT
    );
    CREATE INDEX source_entries_order_idx ON source_entries(source_id, position);
    -- A 304 used to count as a successful first fetch even when the source
    -- still had its placeholder title and had never received a feed.
    UPDATE feed_sources SET last_success_at = NULL
      WHERE source_kind = 'published' AND last_success_at IS NOT NULL
        AND updated_at = created_at AND title = feed_url
        AND NOT EXISTS (SELECT 1 FROM articles WHERE source_id = feed_sources.id);
    UPDATE feeds SET initialized_at = NULL
      WHERE source_id IN (SELECT id FROM feed_sources WHERE last_success_at IS NULL);

    -- Version 62 seeded lists from history. Only import complete responses
    -- received since then. Library ownership preserves the reader's history.
    INSERT INTO source_snapshots
      SELECT id, etag FROM feed_sources
      WHERE last_success_at IS NOT NULL
        AND updated_at >= (SELECT applied_at FROM migrations WHERE version = 62)
        AND NOT ${incompleteSnapshot}
        AND EXISTS (SELECT 1 FROM feeds WHERE source_id = feed_sources.id);
    INSERT INTO source_entries
      SELECT entry.value, feed_sources.id, entry.key FROM source_snapshots
      JOIN feed_sources ON feed_sources.id = source_snapshots.source_id
      CROSS JOIN json_each(feed_sources.current_article_ids) entry;

    CREATE TABLE new_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      feed_url TEXT NOT NULL,
      site_url TEXT,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('published', 'web')),
      web_config TEXT,
      last_match_count INTEGER CHECK(last_match_count >= 0),
      title TEXT NOT NULL,
      refresh_id TEXT,
      refresh_worker INTEGER,
      last_attempt_at TEXT,
      last_success_at TEXT,
      last_http_status INTEGER,
      last_error TEXT,
      next_poll_at TEXT,
      last_error_kind TEXT CHECK(last_error_kind IN (
        'network', 'http', 'timeout', 'parse', 'inaccessible', 'access_blocked',
        'javascript_timeout', 'unsupported_content', 'selection_broken'
      )),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      poll_interval_minutes INTEGER NOT NULL DEFAULT 30
        CHECK(poll_interval_minutes IN (5, 10, 30, 180, 360, 720)),
      publisher_hints TEXT NOT NULL DEFAULT '{}',
      publisher_not_before TEXT,
      request_origin TEXT,
      CHECK (
        (source_kind = 'published' AND web_config IS NULL AND last_match_count IS NULL) OR
        (source_kind = 'web' AND web_config IS NOT NULL AND json_valid(web_config) AND last_match_count IS NOT NULL)
      )
    );
    -- The saved selection is also the key for sharing a web feed. The old
    -- key could still contain a threshold removed from the selection.
    INSERT INTO new_sources SELECT id, feed_url, site_url, source_kind, config_json, last_match_count, title,
      NULL, NULL, last_attempt_at, last_success_at, last_http_status, last_error, next_poll_at,
      last_error_kind, feed_sources.created_at, feed_sources.updated_at, poll_interval_minutes, publisher_hints,
      publisher_not_before, request_origin FROM feed_sources
      LEFT JOIN source_web_feed_configs ON source_web_feed_configs.source_id = feed_sources.id;
    DROP TABLE source_web_feed_configs;
    DROP TABLE feed_sources;
    ALTER TABLE new_sources RENAME TO feed_sources;
    CREATE UNIQUE INDEX published_source_idx ON feed_sources(feed_url) WHERE source_kind = 'published';
    CREATE INDEX web_source_idx ON feed_sources(feed_url) WHERE source_kind = 'web';
    CREATE INDEX feed_sources_due_idx ON feed_sources(next_poll_at) WHERE refresh_id IS NULL;
    CREATE INDEX refreshing_sources_idx ON feed_sources(refresh_worker) WHERE refresh_id IS NOT NULL;

    CREATE TABLE new_feeds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE RESTRICT,
      folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      initialized_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sort_direction TEXT CHECK(sort_direction IN ('newest', 'oldest')),
      delivery_error TEXT,
      site_url TEXT,
      UNIQUE(user_id, source_id),
      UNIQUE(user_id, id),
      FOREIGN KEY(user_id, folder_id) REFERENCES folders(user_id, id)
    );
    INSERT INTO new_feeds SELECT id, user_id, source_id, folder_id, title, paused, initialized_at,
      created_at, updated_at, sort_direction, delivery_error, site_url FROM feeds;
    DROP TABLE feeds;
    ALTER TABLE new_feeds RENAME TO feeds;
    CREATE INDEX feeds_source_id_idx ON feeds(source_id);
    CREATE INDEX feeds_folder_id_idx ON feeds(folder_id);

    CREATE TABLE new_youtube_feeds (
      user_id INTEGER NOT NULL REFERENCES youtube_connections(user_id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      feed_id INTEGER NOT NULL UNIQUE,
      PRIMARY KEY(user_id, channel_id),
      FOREIGN KEY(user_id, feed_id) REFERENCES feeds(user_id, id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    INSERT INTO new_youtube_feeds SELECT user_id, channel_id, feed_id FROM youtube_feeds;
    DROP TABLE youtube_feeds;
    ALTER TABLE new_youtube_feeds RENAME TO youtube_feeds;

    CREATE TABLE new_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      feed_id INTEGER,
      folder_id INTEGER,
      conditions_json TEXT NOT NULL CHECK(json_valid(conditions_json)),
      condition_operator TEXT NOT NULL CHECK(condition_operator IN ('and', 'or')),
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      youtube_generated INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL DEFAULT 'hide'
        CHECK(action IN ('hide', 'mark_read', 'keep', 'hide_content')),
      UNIQUE(user_id, id),
      FOREIGN KEY(user_id, feed_id) REFERENCES feeds(user_id, id) ON DELETE CASCADE,
      FOREIGN KEY(user_id, folder_id) REFERENCES folders(user_id, id) ON DELETE CASCADE
    );
    INSERT INTO new_rules SELECT id, user_id, name, feed_id, folder_id, conditions_json,
      condition_operator, enabled, created_at, updated_at, youtube_generated, action FROM rules;
    DROP TABLE rules;
    ALTER TABLE new_rules RENAME TO rules;
    CREATE INDEX rules_feed_id_idx ON rules(feed_id);
    CREATE INDEX rules_folder_id_idx ON rules(folder_id);
    CREATE INDEX rules_keep_idx ON rules(user_id, feed_id, folder_id)
      WHERE action = 'keep' AND enabled = 1;

    -- Scheduling uses the publisher's recent posting times, even when no
    -- reader accepted the posts or their bodies have since been discarded.
    CREATE TABLE source_posts (
      source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE CASCADE,
      posted_at TEXT NOT NULL,
      PRIMARY KEY(source_id, posted_at)
    ) WITHOUT ROWID;
    INSERT INTO source_posts
      SELECT source_id, schedule_posted_at FROM (
        -- Future dates only count once the post is due.
        SELECT source_id, schedule_posted_at, count(*) FILTER (
          WHERE schedule_posted_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        ) OVER (PARTITION BY source_id ORDER BY schedule_posted_at DESC) AS position FROM (
          SELECT DISTINCT source_id, schedule_posted_at FROM articles
          WHERE schedule_posted_at IS NOT NULL
        )
      ) WHERE position <= ${POSTING_GAP_LIMIT + 1};

    CREATE TABLE new_articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL REFERENCES feed_sources(id) ON DELETE RESTRICT,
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
      extraction_status TEXT NOT NULL DEFAULT 'feed'
        CHECK(extraction_status IN ('pending', 'processing', 'complete', 'failed', 'feed')),
      extraction_error TEXT,
      extraction_attempt INTEGER NOT NULL DEFAULT 0,
      extraction_worker INTEGER,
      image_url TEXT,
      media_json TEXT,
      content_revision INTEGER NOT NULL DEFAULT 1,
      content_bytes INTEGER GENERATED ALWAYS AS (
        coalesce(octet_length(feed_content_html), 0) + coalesce(octet_length(content_html), 0)
      ) VIRTUAL,
      stored_bytes INTEGER GENERATED ALWAYS AS (
        octet_length(external_id) + octet_length(title) + octet_length(summary) +
        coalesce(octet_length(url), 0) + coalesce(octet_length(author), 0) +
        content_bytes +
        coalesce(octet_length(image_url), 0) + coalesce(octet_length(media_json), 0)
      ) STORED,
      UNIQUE(source_id, external_id),
      UNIQUE(source_id, id)
    );
    INSERT INTO new_articles SELECT id, source_id, external_id, title, url, author, published_at,
      discovered_at, summary, feed_content_html, content_html, content_source, extraction_status,
      extraction_error, 0, NULL, image_url, media_json, content_revision FROM articles;
    DROP TABLE articles;
    ALTER TABLE new_articles RENAME TO articles;
    -- Lists and storage checks need only these values, even for long article bodies.
    CREATE INDEX article_stats_idx ON articles(id, published_at, discovered_at, content_bytes, stored_bytes);
    CREATE INDEX extraction_queue_idx ON articles(discovered_at) WHERE extraction_status = 'pending';
    CREATE INDEX processing_articles_idx ON articles(extraction_worker) WHERE extraction_status = 'processing';
    CREATE INDEX articles_url_idx ON articles(url) WHERE url IS NOT NULL;
    CREATE INDEX articles_title_idx ON articles(title) WHERE title <> '';
    ${articleSearchTriggers}

    INSERT INTO sqlite_sequence(name, seq)
      SELECT table_name, id FROM deleted_ids
      WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = deleted_ids.table_name);
    UPDATE sqlite_sequence SET seq = MAX(seq, coalesce(
      (SELECT id FROM deleted_ids WHERE table_name = sqlite_sequence.name), 0
    ));
    DROP TABLE deleted_ids;

    CREATE TABLE library_articles (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE RESTRICT,
      is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0, 1)),
      saved_at TEXT,
      saved_feed_title TEXT,
      CHECK((saved_at IS NULL) = (saved_feed_title IS NULL)),
      PRIMARY KEY(user_id, article_id)
    ) WITHOUT ROWID;
    CREATE INDEX library_article_owners_idx ON library_articles(article_id);
    CREATE INDEX library_saved_idx ON library_articles(user_id, saved_at DESC, article_id DESC)
      WHERE saved_at IS NOT NULL;

    -- The saved copy received the last read-state edit. For conflicting
    -- unsaved deliveries, keep unread work visible.
    INSERT INTO library_articles
      SELECT user_id, article_id, is_read, saved_at, feed_title FROM saved_articles;
    INSERT INTO library_articles(user_id, article_id, is_read)
      SELECT feeds.user_id, feed_articles.article_id, min(feed_articles.is_read)
      FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id
      GROUP BY feeds.user_id, feed_articles.article_id
      ON CONFLICT(user_id, article_id) DO NOTHING;
    DROP TABLE saved_articles;

    CREATE TABLE new_memberships (
      feed_id INTEGER NOT NULL,
      article_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      delivered_at TEXT NOT NULL,
      PRIMARY KEY(feed_id, article_id, user_id),
      FOREIGN KEY(user_id, feed_id) REFERENCES feeds(user_id, id) ON DELETE CASCADE,
      FOREIGN KEY(user_id, article_id) REFERENCES library_articles(user_id, article_id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    INSERT INTO new_memberships
      SELECT feed_id, article_id, feeds.user_id, delivered_at
      FROM feed_articles JOIN feeds ON feeds.id = feed_articles.feed_id;
    DROP TABLE feed_articles;
    ALTER TABLE new_memberships RENAME TO feed_articles;
    CREATE INDEX feed_articles_owners_idx ON feed_articles(article_id, user_id, feed_id);

    DROP TABLE article_rule_matches;
    CREATE TABLE article_rule_matches (
      feed_id INTEGER NOT NULL,
      article_id INTEGER NOT NULL,
      rule_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      PRIMARY KEY(feed_id, article_id, rule_id),
      FOREIGN KEY(feed_id, article_id, user_id)
        REFERENCES feed_articles(feed_id, article_id, user_id) ON DELETE CASCADE,
      FOREIGN KEY(user_id, rule_id) REFERENCES rules(user_id, id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    CREATE INDEX article_rule_matches_rule_idx ON article_rule_matches(rule_id, article_id);

    CREATE TABLE new_summaries (
      user_id INTEGER NOT NULL,
      article_id INTEGER NOT NULL,
      prompt_version INTEGER NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('full', 'feed', 'excerpt')),
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      summary_text TEXT NOT NULL,
      input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens >= 0),
      output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens >= 0),
      generated_at TEXT NOT NULL,
      prompt_id TEXT,
      PRIMARY KEY(article_id, user_id),
      FOREIGN KEY(user_id, article_id) REFERENCES library_articles(user_id, article_id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    INSERT INTO new_summaries
      SELECT user_id, article_id, prompt_version, source_kind, provider, model,
             summary_text, input_tokens, output_tokens, generated_at, prompt_id
      FROM article_ai_summaries ai JOIN library_articles USING(user_id, article_id)
      JOIN articles ON articles.id = ai.article_id AND articles.content_revision = ai.source_revision;
    DROP TABLE article_ai_summaries;
    ALTER TABLE new_summaries RENAME TO article_ai_summaries;

    CREATE TABLE new_translations (
      user_id INTEGER NOT NULL,
      article_id INTEGER NOT NULL,
      target_language TEXT NOT NULL COLLATE NOCASE,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('full', 'feed', 'excerpt')),
      prompt_version INTEGER NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      translation_html TEXT NOT NULL,
      input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens >= 0),
      output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens >= 0),
      generated_at TEXT NOT NULL,
      PRIMARY KEY(article_id, user_id, target_language, source_kind),
      FOREIGN KEY(user_id, article_id) REFERENCES library_articles(user_id, article_id) ON DELETE CASCADE
    ) WITHOUT ROWID;
    INSERT INTO new_translations
      SELECT user_id, article_id, target_language, source_kind, prompt_version, provider,
             model, translation_html, input_tokens, output_tokens, generated_at
      FROM article_ai_translations ai JOIN library_articles USING(user_id, article_id)
      JOIN articles ON articles.id = ai.article_id AND articles.content_revision = ai.source_revision;
    DROP TABLE article_ai_translations;
    ALTER TABLE new_translations RENAME TO article_ai_translations;

    -- A new revision invalidates every reader's results for this article.
    CREATE TRIGGER invalidate_ai_results AFTER UPDATE OF content_revision ON articles
    WHEN NEW.content_revision <> OLD.content_revision
    BEGIN
      DELETE FROM article_ai_summaries WHERE article_id = NEW.id;
      DELETE FROM article_ai_translations WHERE article_id = NEW.id;
    END;

    -- Discard old, undelivered history that no response or reader references.
    DELETE FROM articles
      WHERE NOT EXISTS (SELECT 1 FROM library_articles WHERE article_id = articles.id)
        AND NOT EXISTS (SELECT 1 FROM source_entries WHERE article_id = articles.id);
    UPDATE articles SET extraction_status = 'feed'
      WHERE extraction_status IN ('pending', 'processing')
        AND NOT EXISTS (SELECT 1 FROM library_articles WHERE article_id = articles.id);

    CREATE TRIGGER release_membership AFTER DELETE ON feed_articles BEGIN
      DELETE FROM library_articles
        WHERE user_id = OLD.user_id AND article_id = OLD.article_id AND saved_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM feed_articles
                          WHERE user_id = OLD.user_id AND article_id = OLD.article_id);
    END;
    CREATE TRIGGER release_history AFTER DELETE ON library_articles ${releaseArticle}
    CREATE TRIGGER release_entry AFTER DELETE ON source_entries ${releaseArticle}
    CREATE TRIGGER release_article AFTER DELETE ON articles BEGIN ${releaseSource} END;
    CREATE TRIGGER release_previous_source AFTER UPDATE OF source_id ON articles BEGIN ${releaseSource} END;
    CREATE TRIGGER unsubscribe AFTER DELETE ON feeds
    WHEN NOT EXISTS (SELECT 1 FROM feeds WHERE source_id = OLD.source_id)
    BEGIN ${endSubscription} END;
    CREATE TRIGGER change_source AFTER UPDATE OF source_id ON feeds
    WHEN NEW.source_id <> OLD.source_id AND NOT EXISTS (
      SELECT 1 FROM feeds WHERE source_id = OLD.source_id
    ) BEGIN ${endSubscription} END;
`;
