-- Remove Google-authorized data from the snapshot, never from the live database.
PRAGMA foreign_keys = ON;
PRAGMA secure_delete = ON;
BEGIN;
-- A restored database has no running downloads.
DELETE FROM background_workers;
DELETE FROM quota_leases;
-- Keep reader-owned content. Removing a synced subscription releases its
-- memberships through the same foreign keys as a normal unsubscribe.
DELETE FROM rules WHERE youtube_generated = 1
    AND user_id IN (SELECT user_id FROM youtube_connections);
-- Drop cached channel entries before the subscription links disappear.
-- Other publishers may have readers waiting to resume from their snapshots.
DELETE FROM source_snapshots WHERE source_id IN (
    SELECT source_id FROM feeds JOIN youtube_feeds ON youtube_feeds.feed_id = feeds.id
);
DELETE FROM feeds WHERE id IN (SELECT feed_id FROM youtube_feeds);
DELETE FROM youtube_connections;
DELETE FROM youtube_oauth_states;
COMMIT;
VACUUM;
