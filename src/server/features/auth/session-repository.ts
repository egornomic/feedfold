import type Sqlite from "better-sqlite3";
import {
    accountActivityTouchBefore,
    recordAccountActivity,
} from "../../account-activity.js";
import {
    BUSY,
    BUSY_RETRY_MS,
    tryMaintenanceWrite,
    tryWrite,
} from "../../background/writes.js";
import { toBoolean, writeTransaction } from "../../sqlite.js";
import type { AccountUser } from "./users.js";

export interface StoredSession {
    tokenHash: string;
    createdAt: string;
    expiresAt: string;
}

export interface AuthenticatedSession {
    user: AccountUser;
    tokenHash: string;
    recentAuthAt: string | null;
    passwordEnrolledAt: string | null;
}

interface StoredAuthOperation {
    idHash: string;
    sessionHash: string;
    userId: number;
    startedAt: string;
    passwordEnrolledAt: string | null;
    passkeyIds: string[];
    expiresAt: string;
}

interface SessionRow extends Omit<AccountUser, "hasPassword"> {
    hasPassword: number;
    recentAuthAt: string | null;
    passwordEnrolledAt: string | null;
    lastSeenAt: string;
    lastActiveAt: string;
}

export class SessionRepository {
    private readonly pendingActivity = new Map<string, () => void>();
    private retry: NodeJS.Timeout | undefined;

    constructor(private readonly sqlite: Sqlite.Database) {}

    deleteExpired(at: string, idleCutoff: string): void {
        this.sqlite
            .prepare(
                "DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ?",
            )
            .run(at, idleCutoff);
    }

    insert(userId: number, session: StoredSession): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare(
                    `INSERT INTO sessions (
                        token_hash, user_id, created_at, last_seen_at, expires_at, recent_auth_at
                     ) VALUES (@tokenHash, @userId, @createdAt, @createdAt, @expiresAt, @createdAt)`,
                )
                .run({ ...session, userId });
            this.sqlite
                .prepare("UPDATE users SET last_active_at = ? WHERE id = ?")
                .run(session.createdAt, userId);
        });
    }

    verifyAndTouch(
        hash: string,
        at: string,
        idleCutoff: string,
    ): AuthenticatedSession | null {
        const row = this.sqlite
            .prepare<[string, string, string], SessionRow>(
                `SELECT sessions.recent_auth_at AS recentAuthAt, sessions.last_seen_at AS lastSeenAt,
                        users.last_active_at AS lastActiveAt, users.id, users.public_id AS publicId,
                        users.username, users.has_password AS hasPassword, users.password_enrolled_at AS passwordEnrolledAt
                   FROM sessions JOIN users ON users.id = sessions.user_id
                  WHERE sessions.token_hash = ? AND sessions.expires_at > ?
                    AND sessions.last_seen_at > ? AND users.enabled = 1`,
            )
            .get(hash, at, idleCutoff);
        if (!row) {
            return null;
        }
        const {
            recentAuthAt,
            passwordEnrolledAt,
            lastSeenAt,
            lastActiveAt,
            ...user
        } = row;
        const touchBefore = accountActivityTouchBefore(at);
        if (lastSeenAt <= touchBefore || lastActiveAt <= touchBefore) {
            this.recordActivity(hash, () => {
                if (lastSeenAt <= touchBefore) {
                    this.sqlite
                        .prepare(
                            "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at = ?",
                        )
                        .run(at, hash, lastSeenAt);
                }
                recordAccountActivity(this.sqlite, user.id, at, lastActiveAt);
            });
        }
        return {
            tokenHash: hash,
            recentAuthAt,
            passwordEnrolledAt: user.hasPassword ? passwordEnrolledAt : null,
            user: { ...user, hasPassword: toBoolean(user.hasPassword) },
        };
    }

    // Defer only the timestamps, never the authentication decision. Use the
    // request time even if a refresh holds the writer through several checks.
    private recordActivity(hash: string, touch: () => void) {
        if (this.pendingActivity.has(hash)) {
            return;
        }
        if (!this.retry) {
            const result = tryWrite(this.sqlite, () =>
                writeTransaction(this.sqlite, touch),
            );
            if (result !== BUSY) {
                return;
            }
            this.retry = setInterval(
                () => this.flushActivity(),
                BUSY_RETRY_MS,
            ).unref();
        }
        this.pendingActivity.set(hash, touch);
    }

    flushActivity(mode: "background" | "shutdown" = "background") {
        if (!this.retry) {
            return;
        }
        const result = tryMaintenanceWrite(
            this.sqlite,
            () =>
                writeTransaction(this.sqlite, () => {
                    for (const touch of this.pendingActivity.values()) {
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
        this.pendingActivity.clear();
    }

    delete(hash: string): void {
        this.sqlite
            .prepare("DELETE FROM sessions WHERE token_hash = ?")
            .run(hash);
    }

    markRecentlyAuthenticated(hash: string, at: string): boolean {
        return (
            this.sqlite
                .prepare(
                    "UPDATE sessions SET recent_auth_at = ? WHERE token_hash = ?",
                )
                .run(at, hash).changes > 0
        );
    }

    storeOperation(operation: StoredAuthOperation): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare("DELETE FROM auth_operations WHERE expires_at <= ?")
                .run(operation.startedAt);
            this.sqlite
                .prepare(
                    `INSERT INTO auth_operations (
                        id_hash, session_hash, user_id, started_at, password_enrolled_at,
                        passkey_ids_json, expires_at
                     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    operation.idHash,
                    operation.sessionHash,
                    operation.userId,
                    operation.startedAt,
                    operation.passwordEnrolledAt,
                    JSON.stringify(operation.passkeyIds),
                    operation.expiresAt,
                );
        });
    }

    operation(idHash: string, sessionHash: string, at: string) {
        const row = this.sqlite
            .prepare<
                [string, string, string],
                { passwordEnrolledAt: string | null; passkeyIds: string }
            >(
                `SELECT password_enrolled_at AS passwordEnrolledAt, passkey_ids_json AS passkeyIds
                   FROM auth_operations
                  WHERE id_hash = ? AND session_hash = ? AND expires_at > ?`,
            )
            .get(idHash, sessionHash, at);
        if (!row) {
            return null;
        }
        return {
            passwordEnrolledAt: row.passwordEnrolledAt,
            passkeyIds: JSON.parse(row.passkeyIds) as string[],
        };
    }
}
