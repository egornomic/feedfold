import type Sqlite from "better-sqlite3";
import {
    BUSY,
    BUSY_RETRY_MS,
    tryMaintenanceWrite,
    tryWrite,
} from "./background/writes.js";
import { now, writeTransaction } from "./sqlite.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const ACCOUNT_ACTIVITY_TOUCH_MINUTES = 5;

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

export class AccountActivity {
    private readonly pending = new Map<number | string, () => void>();
    private retry: NodeJS.Timeout | undefined;

    constructor(private readonly sqlite: Sqlite.Database) {}

    // Hosted checks already read both timestamps. The Mac app has a local
    // account but no login session, so only its account clock needs a lookup.
    record(userId: number, at = now(), visit?: VerifiedVisit) {
        const cutoff = before(at, ACCOUNT_ACTIVITY_TOUCH_MINUTES * MINUTE_MS);
        const lastActiveAt =
            visit?.lastActiveAt ??
            this.sqlite
                .prepare<[number], string>(
                    "SELECT last_active_at FROM users WHERE id = ?",
                )
                .pluck()
                .get(userId);
        const accountDue = lastActiveAt && lastActiveAt <= cutoff;
        const sessionDue = visit && visit.lastSeenAt <= cutoff;
        if (!accountDue && !sessionDue) {
            return;
        }

        // Defer only timestamps, never the authentication decision. Keep the
        // original request time when several checks meet the same writer.
        const key = visit?.hash ?? userId;
        if (this.pending.has(key)) {
            return;
        }
        const touch = () => {
            if (sessionDue) {
                this.sqlite
                    .prepare(
                        "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at = ?",
                    )
                    .run(at, visit.hash, visit.lastSeenAt);
            }
            if (accountDue) {
                this.sqlite
                    .prepare(
                        "UPDATE users SET last_active_at = ? WHERE id = ? AND last_active_at <= ?",
                    )
                    .run(at, userId, cutoff);
            }
        };
        if (!this.retry) {
            const result = tryWrite(this.sqlite, () =>
                writeTransaction(this.sqlite, touch),
            );
            if (result !== BUSY) {
                return;
            }
            this.retry = setInterval(
                () => this.flush("background"),
                BUSY_RETRY_MS,
            ).unref();
        }
        this.pending.set(key, touch);
    }

    close() {
        this.flush("shutdown");
    }

    private flush(mode: "background" | "shutdown") {
        if (!this.retry) {
            return;
        }
        const result = tryMaintenanceWrite(
            this.sqlite,
            () =>
                writeTransaction(this.sqlite, () => {
                    for (const touch of this.pending.values()) {
                        touch();
                    }
                }),
            mode,
        );
        if (result !== undefined && mode === "background") {
            return;
        }
        clearInterval(this.retry);
        this.retry = undefined;
        this.pending.clear();
    }
}
