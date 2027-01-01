import { realpathSync } from "node:fs";
import Sqlite from "better-sqlite3";
import { enableWal, writeTransaction } from "./sqlite.js";

export const requestLimitSchema = `
    CREATE TABLE auth_rate_limits (
        key_hash TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
    );
    CREATE INDEX auth_rate_limits_reset_at_idx ON auth_rate_limits(reset_at);`;

export interface RequestLimit {
    attempts: number;
    windowMs: number;
}

// All servers must charge the same IP budget before verifying a session.
// Give that short-lived counter its own writer. Account cooldowns stay with
// the library, including in backups.
function openBurstLimits(library: Sqlite.Database) {
    const limits = new Sqlite(`${realpathSync(library.name)}.requests.db`);
    try {
        enableWal(limits);
        writeTransaction(limits, () => {
            if (limits.pragma("user_version", { simple: true })) {
                return;
            }
            limits.exec(requestLimitSchema);
            // Carry active windows across the cutover. The keys are opaque,
            // so copy all unexpired counters once and let unused ones expire.
            const active = library.prepare(
                "SELECT key_hash, attempts, reset_at FROM auth_rate_limits WHERE reset_at > ?",
            );
            const insert = limits.prepare(
                "INSERT INTO auth_rate_limits VALUES (@key_hash, @attempts, @reset_at)",
            );
            for (const row of active.iterate(Date.now())) {
                insert.run(row);
            }
            limits.pragma("user_version = 1");
        });
        return limits;
    } catch (error) {
        limits.close();
        throw error;
    }
}

export class RequestLimits {
    private bursts?: Sqlite.Database;

    constructor(private readonly sqlite: Sqlite.Database) {}

    close() {
        this.bursts?.close();
    }

    consume(
        keyHash: string,
        { attempts: limit, windowMs }: RequestLimit,
        scope: "library" | "burst" = "library",
    ): number | null {
        let sqlite = this.sqlite;
        if (scope === "burst" && !sqlite.memory) {
            this.bursts ??= openBurstLimits(sqlite);
            sqlite = this.bursts;
        }
        const currentMs = Date.now();
        return writeTransaction(sqlite, () => {
            sqlite
                .prepare("DELETE FROM auth_rate_limits WHERE reset_at <= ?")
                .run(currentMs);
            const row = sqlite
                .prepare(
                    "SELECT attempts, reset_at AS resetAt FROM auth_rate_limits WHERE key_hash = ?",
                )
                .get(keyHash) as
                | { attempts: number; resetAt: number }
                | undefined;
            if (row && row.attempts >= limit) {
                return Math.max(
                    1,
                    Math.ceil((row.resetAt - currentMs) / 1_000),
                );
            }
            if (row) {
                sqlite
                    .prepare(
                        "UPDATE auth_rate_limits SET attempts = attempts + 1 WHERE key_hash = ?",
                    )
                    .run(keyHash);
            } else {
                sqlite
                    .prepare(
                        "INSERT INTO auth_rate_limits (key_hash, " +
                            "attempts, reset_at) VALUES (?, 1, ?)",
                    )
                    .run(keyHash, currentMs + windowMs);
            }
            return null;
        });
    }

    refund(keyHash: string): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare(
                    "DELETE FROM auth_rate_limits WHERE key_hash = ? AND attempts <= 1",
                )
                .run(keyHash);
            this.sqlite
                .prepare(
                    "UPDATE auth_rate_limits SET attempts = attempts - 1 " +
                        "WHERE key_hash = ? AND attempts > 1",
                )
                .run(keyHash);
        });
    }

    clear(keyHash: string): void {
        this.sqlite
            .prepare("DELETE FROM auth_rate_limits WHERE key_hash = ?")
            .run(keyHash);
    }
}
