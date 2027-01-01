import {
    BUSY,
    BUSY_RETRY_MS,
    tryMaintenanceWrite,
    tryWrite,
} from "./background/writes.js";
import type { RequestDatabase } from "./request-database.js";
import { now, writeTransaction } from "./sqlite.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const TOUCH_INTERVAL_MS = 5 * MINUTE_MS;

function before(at: string, milliseconds: number): string {
    return new Date(Date.parse(at) - milliseconds).toISOString();
}

export function accountActivityCutoff(at: string, windowDays: number): string {
    return before(at, windowDays * DAY_MS);
}

interface VerifiedVisit {
    hash: string;
    lastSeenAt: string;
    lastActiveAt: string;
}

interface Visit {
    userId: number;
    key: string;
    lastSeenAt: string | null;
    at: string;
}

export class AccountActivity {
    private retry: NodeJS.Timeout | undefined;

    constructor(private readonly database: RequestDatabase) {}

    // A verified visit can cross the idle deadline before it reaches the
    // library. It counts only for the exact session timestamp we observed.
    pendingSession(hash: string, idleCutoff: string) {
        const previous = this.database.connection
            .prepare<[string, string], string>(
                "SELECT last_seen_at FROM pending_activity WHERE visit_key = ? AND visited_at > ?",
            )
            .pluck()
            .get(hash, idleCutoff);
        if (previous) {
            // The server that recorded the visit may have stopped.
            this.retryPending();
        }
        return previous;
    }

    record(userId: number, at = now(), session?: VerifiedVisit) {
        const { library } = this.database;
        const cutoff = before(at, TOUCH_INTERVAL_MS);
        const lastActiveAt =
            session?.lastActiveAt ??
            library
                .prepare<[number], string>(
                    "SELECT last_active_at FROM users WHERE id = ?",
                )
                .pluck()
                .get(userId);
        const sessionDue = session && session.lastSeenAt <= cutoff;
        const accountDue = lastActiveAt && lastActiveAt <= cutoff;
        if (!sessionDue && !accountDue) {
            return;
        }

        // A visit on another device can put these on different intervals.
        const visits: Visit[] = [];
        if (sessionDue) {
            visits.push({
                userId,
                key: session.hash,
                lastSeenAt: session.lastSeenAt,
                at,
            });
        }
        if (accountDue) {
            visits.push({
                userId,
                key: `user:${userId}`,
                lastSeenAt: null,
                at,
            });
        }
        if (
            !this.retry &&
            tryWrite(library, () => this.save(visits)) !== BUSY
        ) {
            return;
        }

        // Apply the same five-minute interval while the writer is busy.
        const { connection } = this.database;
        writeTransaction(connection, () => {
            const queue = connection.prepare(
                `INSERT INTO pending_activity (user_id, visit_key, last_seen_at, visited_at)
                 VALUES (@userId, @key, @lastSeenAt, @at)
                 ON CONFLICT(visit_key) DO UPDATE SET
                    last_seen_at = excluded.last_seen_at, visited_at = excluded.visited_at
                 WHERE pending_activity.visited_at <= @cutoff`,
            );
            for (const visit of visits) {
                queue.run({ ...visit, cutoff });
            }
        });
        this.retryPending();
    }

    private retryPending() {
        this.retry ??= setInterval(() => {
            const result = tryMaintenanceWrite(this.database.library, () =>
                this.flush(),
            );
            if (result === undefined) {
                clearInterval(this.retry);
                this.retry = undefined;
            }
        }, BUSY_RETRY_MS).unref();
    }

    private save(visits: Visit[]) {
        const { library } = this.database;
        writeTransaction(library, () => {
            for (const { userId, key, lastSeenAt, at } of visits) {
                if (lastSeenAt !== null) {
                    library
                        .prepare(
                            "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at = ?",
                        )
                        .run(at, key, lastSeenAt);
                } else {
                    library
                        .prepare(
                            "UPDATE users SET last_active_at = ? WHERE id = ? AND last_active_at <= ?",
                        )
                        .run(at, userId, before(at, TOUCH_INTERVAL_MS));
                }
            }
        });
    }

    // Commit the visits before removing them. The timestamp guards make
    // it safe for another server to finish the same batch.
    flush() {
        const { connection } = this.database;
        const visits = connection
            .prepare<[], Visit>(
                `SELECT user_id AS userId, visit_key AS key, last_seen_at AS lastSeenAt,
                        visited_at AS at FROM pending_activity ORDER BY visited_at`,
            )
            .all();
        if (!visits.length) {
            return;
        }
        this.save(visits);
        writeTransaction(connection, () => {
            const remove = connection.prepare(
                "DELETE FROM pending_activity WHERE visit_key = ? AND visited_at = ?",
            );
            for (const visit of visits) {
                remove.run(visit.key, visit.at);
            }
        });
    }

    close() {
        if (this.retry) {
            clearInterval(this.retry);
            tryMaintenanceWrite(
                this.database.library,
                () => this.flush(),
                "shutdown",
            );
        }
    }
}
