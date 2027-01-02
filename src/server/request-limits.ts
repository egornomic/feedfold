import type { RequestDatabase } from "./request-database.js";
import { writeTransaction } from "./sqlite.js";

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

export class RequestLimits {
    constructor(private readonly database: RequestDatabase) {}

    consume(
        keyHash: string,
        { attempts: limit, windowMs }: RequestLimit,
        scope: "library" | "burst" = "library",
    ): number | null {
        const sqlite =
            scope === "burst"
                ? this.database.connection
                : this.database.library;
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
        const sqlite = this.database.library;
        writeTransaction(sqlite, () => {
            sqlite
                .prepare(
                    "DELETE FROM auth_rate_limits WHERE key_hash = ? AND attempts <= 1",
                )
                .run(keyHash);
            sqlite
                .prepare(
                    "UPDATE auth_rate_limits SET attempts = attempts - 1 " +
                        "WHERE key_hash = ? AND attempts > 1",
                )
                .run(keyHash);
        });
    }

    clear(keyHash: string): void {
        this.database.library
            .prepare("DELETE FROM auth_rate_limits WHERE key_hash = ?")
            .run(keyHash);
    }
}
