import type Sqlite from "better-sqlite3";
import type { YouTubeSyncStatus } from "../../../shared/youtube-sync.js";
import { ApplicationApiError } from "../../errors.js";
import { now, writeTransaction } from "../../sqlite.js";
import { digest, type YouTubeTokenCipher } from "./crypto.js";
import type { YouTubeChannel } from "./google.js";

const HOUR = 3_600_000;
const after = (delay: number) => new Date(Date.now() + delay).toISOString();

type Status = Omit<YouTubeSyncStatus, "available" | "connected">;

function connectionChanged() {
    return new ApplicationApiError(
        409,
        "The YouTube connection changed. Check the current connection in Settings.",
    );
}

export class YouTubeRepository {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly cipher: YouTubeTokenCipher,
    ) {}

    status(userId: number) {
        return this.sqlite
            .prepare<[number], Status>(`
            SELECT channel_title AS channelTitle, last_sync_at AS lastSyncAt, next_sync_at AS nextSyncAt, error,
                (SELECT count(*) FROM youtube_feeds WHERE user_id = youtube_connections.user_id) AS feedCount
            FROM youtube_connections WHERE user_id = ?
        `)
            .get(userId);
    }

    storeState(
        userId: number,
        sessionToken: string,
        state: string,
        verifier: string,
        filterShorts: boolean,
    ): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare(
                    "DELETE FROM youtube_oauth_states WHERE expires_at <= ? OR user_id = ?",
                )
                .run(now(), userId);
            this.sqlite
                .prepare(
                    "INSERT INTO youtube_oauth_states (state_hash, user_id, " +
                        "session_hash, verifier, expires_at, filter_shorts) " +
                        "VALUES (?, ?, ?, ?, ?, ?)",
                )
                .run(
                    digest(state),
                    userId,
                    digest(sessionToken),
                    this.cipher.encrypt(userId, verifier),
                    after(10 * 60_000),
                    Number(filterShorts),
                );
        });
    }

    consumeState(userId: number, sessionToken: string, state: string) {
        const row = this.sqlite
            .prepare(`DELETE FROM youtube_oauth_states
      WHERE state_hash = ? AND user_id = ? AND session_hash = ? AND expires_at > ?
      RETURNING verifier, filter_shorts`)
            .get(digest(state), userId, digest(sessionToken), now()) as
            | { verifier: string; filter_shorts: number }
            | undefined;
        if (!row) {
            return null;
        }
        return {
            verifier: this.cipher.decrypt(userId, row.verifier),
            filterShorts: row.filter_shorts === 1,
        };
    }

    saveConnection(
        userId: number,
        channel: YouTubeChannel,
        refreshToken: string,
    ) {
        const encrypted = this.cipher.encrypt(userId, refreshToken);
        const result = this.sqlite
            .prepare(`
            INSERT INTO youtube_connections (user_id, channel_id, channel_title, refresh_token, last_attempt_at, next_sync_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET channel_title = excluded.channel_title,
                refresh_token = excluded.refresh_token, last_attempt_at = excluded.last_attempt_at,
                next_sync_at = excluded.next_sync_at, error = NULL
            WHERE channel_id = excluded.channel_id
        `)
            .run(
                userId,
                channel.id,
                channel.title,
                encrypted,
                now(),
                after(HOUR),
            );
        if (!result.changes) {
            throw new ApplicationApiError(
                409,
                "Disconnect the current YouTube channel before connecting a different one.",
            );
        }
        return encrypted;
    }

    encryptedRefreshToken(userId: number) {
        return this.sqlite
            .prepare<[number], string>(
                "SELECT refresh_token FROM youtube_connections WHERE user_id = ?",
            )
            .pluck()
            .get(userId);
    }

    // Each authorization stores a newly encrypted token, even when the
    // reader reconnects the same channel. Compare it inside the write.
    requireCurrent(userId: number, encrypted: string | undefined) {
        if (this.encryptedRefreshToken(userId) !== encrypted) {
            throw connectionChanged();
        }
    }

    dueAccounts() {
        return this.sqlite
            .prepare<[string], number>(`
            SELECT connection.user_id FROM youtube_connections connection
            JOIN users ON users.id = connection.user_id WHERE connection.next_sync_at <= ?
            AND users.enabled = 1
        `)
            .pluck()
            .all(now());
    }

    // Another server may have finished the sync since this worker listed it.
    claimDueSync(userId: number) {
        const at = now();
        return this.sqlite
            .prepare<[string, string, number, string], string>(`
            UPDATE youtube_connections SET last_attempt_at = ?, next_sync_at = ?
            WHERE user_id = ? AND next_sync_at <= ? RETURNING refresh_token
        `)
            .pluck()
            .get(at, after(HOUR), userId, at);
    }

    syncFailed(userId: number, encrypted: string, message: string) {
        const result = this.sqlite
            .prepare(
                "UPDATE youtube_connections SET error = ? WHERE user_id = ? AND refresh_token = ?",
            )
            .run(message, userId, encrypted);
        if (!result.changes) {
            throw connectionChanged();
        }
    }

    managedFeeds(userId: number) {
        return this.sqlite
            .prepare<[number], { channelId: string; feedId: number }>(
                "SELECT channel_id AS channelId, feed_id AS feedId FROM youtube_feeds WHERE user_id = ?",
            )
            .all(userId);
    }

    finishSync(userId: number, added: Map<string, number>) {
        const result = this.sqlite
            .prepare(`
            UPDATE youtube_connections SET last_sync_at = ?, next_sync_at = ?, error = NULL WHERE user_id = ?
        `)
            .run(now(), after(24 * HOUR), userId);
        if (!result.changes) {
            throw new ApplicationApiError(409, "Connect YouTube first.");
        }
        const track = this.sqlite.prepare(
            "INSERT INTO youtube_feeds (user_id, channel_id, feed_id) VALUES (?, ?, ?)",
        );
        for (const [channelId, feedId] of added) {
            track.run(userId, channelId, feedId);
        }
    }

    removeConnection(userId: number) {
        this.sqlite
            .prepare("DELETE FROM youtube_connections WHERE user_id = ?")
            .run(userId);
        this.sqlite
            .prepare("DELETE FROM youtube_oauth_states WHERE user_id = ?")
            .run(userId);
    }

    expireStates() {
        this.sqlite
            .prepare("DELETE FROM youtube_oauth_states WHERE expires_at <= ?")
            .run(now());
    }
}
