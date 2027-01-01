import type Sqlite from "better-sqlite3";
import { now } from "./sqlite.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const ACCOUNT_ACTIVITY_TOUCH_MINUTES = 5;

function before(at: string, milliseconds: number): string {
    return new Date(Date.parse(at) - milliseconds).toISOString();
}

export function accountActivityCutoff(at: string, windowDays: number): string {
    return before(at, windowDays * DAY_MS);
}

export function accountActivityTouchBefore(at: string): string {
    return before(at, ACCOUNT_ACTIVITY_TOUCH_MINUTES * MINUTE_MS);
}

export function recordAccountActivity(
    sqlite: Sqlite.Database,
    userId: number,
    at = now(),
    lastActiveAt?: string,
): void {
    const touchBefore = accountActivityTouchBefore(at);
    const lastActivity =
        lastActiveAt ??
        sqlite
            .prepare<[number], string>(
                "SELECT last_active_at FROM users WHERE id = ?",
            )
            .pluck()
            .get(userId);
    if (!lastActivity || lastActivity > touchBefore) {
        return;
    }
    sqlite
        .prepare(
            "UPDATE users SET last_active_at = ? WHERE id = ? AND last_active_at <= ?",
        )
        .run(at, userId, touchBefore);
}
