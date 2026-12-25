-- Remove Google-authorized data from the snapshot, never from the live database.
PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON;
BEGIN;
-- Keep reader-owned content. Removing a synced subscription releases its
-- memberships through the same foreign keys as a normal unsubscribe.
DELETE FROM rules WHERE youtube_generated = 1
    AND user_id IN (SELECT user_id FROM youtube_connections);
DELETE FROM feeds WHERE id IN (SELECT feed_id FROM youtube_feeds);
DELETE FROM youtube_connections;
DELETE FROM youtube_oauth_states;

-- Rebuild the publisher cache from a full response on the next refresh.
DELETE FROM source_snapshots;
DELETE FROM articles
    WHERE NOT EXISTS (SELECT 1 FROM library_articles WHERE article_id = articles.id);
DELETE FROM feed_sources
    WHERE NOT EXISTS (SELECT 1 FROM feeds WHERE source_id = feed_sources.id)
      AND NOT EXISTS (SELECT 1 FROM articles WHERE source_id = feed_sources.id);
COMMIT;
VACUUM;
