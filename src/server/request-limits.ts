import type Sqlite from "better-sqlite3";

export interface RequestLimit {
    attempts: number;
    windowMs: number;
}

export class RequestLimits {
    constructor(private readonly sqlite: Sqlite.Database) {}

    consume(
        keyHash: string,
        { attempts: limit, windowMs }: RequestLimit,
        currentMs = Date.now(),
    ): number | null {
        const consume = this.sqlite.transaction(() => {
            this.sqlite
                .prepare("DELETE FROM auth_rate_limits WHERE reset_at <= ?")
                .run(currentMs);
            const row = this.sqlite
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
                this.sqlite
                    .prepare(
                        "UPDATE auth_rate_limits SET attempts = attempts + 1 WHERE key_hash = ?",
                    )
                    .run(keyHash);
            } else {
                this.sqlite
                    .prepare(
                        "INSERT INTO auth_rate_limits (key_hash, " +
                            "attempts, reset_at) VALUES (?, 1, ?)",
                    )
                    .run(keyHash, currentMs + windowMs);
            }
            return null;
        });
        return consume.immediate();
    }

    refund(keyHash: string): void {
        const reduce = this.sqlite.transaction(() => {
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
        reduce.immediate();
    }

    clear(keyHash: string): void {
        this.sqlite
            .prepare("DELETE FROM auth_rate_limits WHERE key_hash = ?")
            .run(keyHash);
    }
}
