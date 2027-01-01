import type Sqlite from "better-sqlite3";
import {
    DEFAULT_ARTICLE_SUMMARY_PROMPT,
    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
    DEFAULT_CUSTOM_PROMPTS,
} from "../../../shared/ai-prompts.js";
import { DEFAULT_ARTICLE_ORDERING } from "../../../shared/reading-options.js";
import type { QuotaService } from "../../quota.js";
import type { RequestLimits } from "../../request-limits.js";
import { writeTransaction } from "../../sqlite.js";
import { InvitationRepository } from "./invitation-repository.js";
import { type NewPasskey, PasskeyRepository } from "./passkey-repository.js";

const LEGACY_OWNER = "__legacy_owner__";

export interface StoredUser {
    id: number;
    publicId: string;
    username: string;
    passwordHash: string;
    hasPassword: boolean;
    passwordEnrolledAt: string | null;
    webauthnUserId: Buffer;
}

export interface StoredSession {
    tokenHash: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    recentAuthAt: string;
}

export interface AuthenticatedSession {
    user: Pick<StoredUser, "id" | "publicId" | "username" | "hasPassword">;
    tokenHash: string;
    recentAuthAt: string | null;
    passwordEnrolledAt: string | null;
}

export interface StoredPendingRegistration {
    inviteHash: string | null;
    idHash: string;
    username: string;
    webauthnUserId: Buffer;
    challenge: string;
    origin: string;
    rpId: string;
    expiresAt: string;
}

export interface StoredAuthOperation {
    idHash: string;
    sessionHash: string;
    userId: number;
    startedAt: string;
    passwordEnrolledAt: string | null;
    passkeyIds: string[];
    expiresAt: string;
}

export type Signup =
    | { kind: "password"; username: string; webauthnUserId: Buffer }
    | { kind: "passkey"; idHash: string; passkey: NewPasskey };

interface Registration {
    signup: Signup;
    passwordHash: string;
    publicId: string;
    pollIntervalMinutes: number;
    session: StoredSession;
    maxAccounts: number;
    inviteHash: string | null;
}

type StoredRegistrationResult =
    | { status: "created"; user: StoredUser }
    | { status: "unavailable" }
    | { status: "invite-unavailable" };

export type StorePendingRegistrationResult =
    "stored" | "unavailable" | "invite-unavailable";

function booleanRow<T extends { hasPassword: number }>(
    row: T,
): Omit<T, "hasPassword"> & {
    hasPassword: boolean;
} {
    return { ...row, hasPassword: row.hasPassword === 1 };
}

export class AuthRepository {
    readonly invitations: InvitationRepository;
    readonly passkeys: PasskeyRepository;
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly quotas: QuotaService,
        readonly requestLimits: RequestLimits,
    ) {
        this.invitations = new InvitationRepository(sqlite);
        this.passkeys = new PasskeyRepository(sqlite);
    }

    authHashSecret(): Buffer {
        return this.sqlite
            .prepare(
                "SELECT value FROM auth_secrets WHERE name = 'limiter-hmac'",
            )
            .pluck()
            .get() as Buffer;
    }

    deleteExpiredSessions(at: string, idleCutoff: string): void {
        this.sqlite
            .prepare(
                "DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ?",
            )
            .run(at, idleCutoff);
    }

    registrationStatus(maxAccounts: number): "available" | "full" | "quota" {
        if (!this.quotas.canRegisterAccount()) {
            return "quota";
        }
        return this.hasAccountSlot(maxAccounts) ? "available" : "full";
    }

    private hasAccountSlot(maxAccounts: number): boolean {
        if (maxAccounts <= 0) {
            return false;
        }
        const count = this.sqlite
            .prepare("SELECT COUNT(*) FROM users WHERE enabled = 1")
            .pluck()
            .get() as number;
        return count < maxAccounts;
    }

    private createUser(
        {
            username,
            webauthnUserId,
        }: Pick<StoredUser, "username" | "webauthnUserId">,
        {
            signup,
            passwordHash,
            publicId,
            pollIntervalMinutes,
            session,
        }: Registration,
    ): StoredUser {
        const at = session.createdAt;
        const hasPassword = signup.kind === "password";
        const passwordEnrolledAt = hasPassword ? at : null;
        const legacy = this.sqlite
            .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
            .get(LEGACY_OWNER) as { id: number } | undefined;
        let id: number;
        if (legacy) {
            this.sqlite
                .prepare(
                    `UPDATE users
           SET username = ?, password_hash = ?, has_password = ?, password_enrolled_at = ?,
               public_id = ?, webauthn_user_id = ?, enabled = 1, updated_at = ?
           WHERE id = ?`,
                )
                .run(
                    username,
                    passwordHash,
                    hasPassword ? 1 : 0,
                    passwordEnrolledAt,
                    publicId,
                    webauthnUserId,
                    at,
                    legacy.id,
                );
            id = legacy.id;
            // An unclaimed server can predate the current signup default.
            this.sqlite
                .prepare("UPDATE settings SET ordering = ? WHERE user_id = ?")
                .run(DEFAULT_ARTICLE_ORDERING, id);
        } else {
            const result = this.sqlite
                .prepare(
                    `INSERT INTO users (
             username, password_hash, has_password, password_enrolled_at, public_id,
             webauthn_user_id, enabled, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
                )
                .run(
                    username,
                    passwordHash,
                    hasPassword ? 1 : 0,
                    passwordEnrolledAt,
                    publicId,
                    webauthnUserId,
                    at,
                    at,
                );
            id = Number(result.lastInsertRowid);
            this.sqlite
                .prepare(
                    `INSERT INTO settings (
           user_id, ordering, poll_interval_minutes, single_key_shortcuts, mark_read_on_scroll,
           show_youtube_descriptions, translation_language, summary_prompt,
           translation_prompt, custom_prompts_json
         ) VALUES (?, ?, ?, 1, 1, 0, 'English', ?, ?, ?)`,
                )
                .run(
                    id,
                    DEFAULT_ARTICLE_ORDERING,
                    pollIntervalMinutes,
                    DEFAULT_ARTICLE_SUMMARY_PROMPT,
                    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
                    JSON.stringify(DEFAULT_CUSTOM_PROMPTS),
                );
        }
        return {
            id,
            publicId,
            username,
            passwordHash,
            hasPassword,
            passwordEnrolledAt,
            webauthnUserId,
        };
    }

    private usernameTaken(username: string) {
        return !!this.sqlite
            .prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE")
            .get(username);
    }

    // Recheck the invitation and account limits under the write lock. Passkey
    // verification and password hashing both happen before this transaction.
    registerUserWithSession(
        registration: Registration,
    ): StoredRegistrationResult {
        const { inviteHash, session, signup, maxAccounts } = registration;
        return writeTransaction(this.sqlite, (): StoredRegistrationResult => {
            if (
                inviteHash &&
                !this.invitations.available(inviteHash, session.createdAt)
            ) {
                return { status: "invite-unavailable" };
            }
            this.quotas.assertCanRegisterAccount();
            const account =
                signup.kind === "passkey"
                    ? this.consumeRegistration(signup.idHash, session.createdAt)
                    : signup;
            if (
                !account ||
                !this.hasAccountSlot(maxAccounts) ||
                this.usernameTaken(account.username) ||
                (signup.kind === "passkey" &&
                    this.passkeys.exists(signup.passkey.id))
            ) {
                return { status: "unavailable" };
            }
            const user = this.createUser(account, registration);
            if (signup.kind === "passkey") {
                this.passkeys.insert(user.id, signup.passkey);
            }
            this.invitations.redeem(inviteHash, user.publicId);
            this.insertSession(user.id, session);
            this.quotas.assertGlobalStorage();
            return { status: "created", user };
        });
    }

    private consumeRegistration(idHash: string, at: string) {
        const pending = this.pendingRegistration(idHash, at);
        this.sqlite
            .prepare("DELETE FROM pending_registrations WHERE id_hash = ?")
            .run(idHash);
        return pending;
    }

    storePendingRegistration(
        pending: StoredPendingRegistration,
        maxAccounts: number,
    ): StorePendingRegistrationResult {
        return writeTransaction(this.sqlite, () => {
            if (
                pending.inviteHash &&
                !this.invitations.available(
                    pending.inviteHash,
                    new Date().toISOString(),
                )
            ) {
                return "invite-unavailable";
            }
            this.sqlite
                .prepare(
                    "DELETE FROM pending_registrations WHERE expires_at <= ?",
                )
                .run(new Date().toISOString());
            if (
                this.registrationStatus(maxAccounts) !== "available" ||
                this.usernameTaken(pending.username)
            ) {
                return "unavailable";
            }
            this.sqlite
                .prepare(
                    `INSERT INTO pending_registrations (
             id_hash, username, webauthn_user_id, challenge, origin, rp_id, expires_at, invite_hash
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    pending.idHash,
                    pending.username,
                    pending.webauthnUserId,
                    pending.challenge,
                    pending.origin,
                    pending.rpId,
                    pending.expiresAt,
                    pending.inviteHash,
                );
            return "stored";
        });
    }

    pendingRegistration(
        idHash: string,
        at: string,
    ): StoredPendingRegistration | null {
        return (
            (this.sqlite
                .prepare(
                    `SELECT id_hash AS idHash, username, webauthn_user_id AS webauthnUserId,
                  challenge, origin, rp_id AS rpId, expires_at AS expiresAt,
                  invite_hash AS inviteHash
           FROM pending_registrations WHERE id_hash = ? AND expires_at > ?`,
                )
                .get(idHash, at) as StoredPendingRegistration | undefined) ??
            null
        );
    }

    findEnabledUser(identifier: string | number): StoredUser | null {
        const condition =
            typeof identifier === "string"
                ? "username = ? COLLATE NOCASE"
                : "id = ?";
        const row = this.sqlite
            .prepare(
                `SELECT id, public_id AS publicId, username, password_hash AS passwordHash,
                has_password AS hasPassword, password_enrolled_at AS passwordEnrolledAt,
                webauthn_user_id AS webauthnUserId
         FROM users WHERE ${condition} AND enabled = 1`,
            )
            .get(identifier) as
            | (Omit<StoredUser, "hasPassword"> & { hasPassword: number })
            | undefined;
        return row ? booleanRow(row) : null;
    }

    insertSession(userId: number, session: StoredSession): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare(
                    `INSERT INTO sessions (
             token_hash, user_id, created_at, last_seen_at, expires_at, recent_auth_at
           ) VALUES (?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    session.tokenHash,
                    userId,
                    session.createdAt,
                    session.lastSeenAt,
                    session.expiresAt,
                    session.recentAuthAt,
                );
            this.sqlite
                .prepare("UPDATE users SET last_active_at = ? WHERE id = ?")
                .run(session.lastSeenAt, userId);
        });
    }

    touchUserActivity(
        userId: number,
        at: string,
        touchBefore: string,
        lastActiveAt?: string,
    ): void {
        const lastActivity =
            lastActiveAt ??
            this.sqlite
                .prepare<[number], string>(
                    "SELECT last_active_at FROM users WHERE id = ?",
                )
                .pluck()
                .get(userId);
        if (!lastActivity || lastActivity > touchBefore) {
            return;
        }
        this.sqlite
            .prepare(
                "UPDATE users SET last_active_at = ? WHERE id = ? AND last_active_at <= ?",
            )
            .run(at, userId, touchBefore);
    }

    sessionForTokenHash(
        hash: string,
        at: string,
        idleCutoff: string,
        touchBefore: string,
    ): AuthenticatedSession | null {
        const row = this.sqlite
            .prepare(
                `SELECT sessions.recent_auth_at AS recentAuthAt, sessions.last_seen_at AS lastSeenAt,
                 users.last_active_at AS lastActiveAt, users.id, users.public_id AS publicId,
                 users.username, users.has_password AS hasPassword, users.password_enrolled_at AS passwordEnrolledAt
                 FROM sessions JOIN users ON users.id = sessions.user_id
                 WHERE sessions.token_hash = ? AND sessions.expires_at > ?
                   AND sessions.last_seen_at > ? AND users.enabled = 1`,
            )
            .get(hash, at, idleCutoff) as
            | {
                  id: number;
                  publicId: string;
                  username: string;
                  hasPassword: number;
                  recentAuthAt: string | null;
                  passwordEnrolledAt: string | null;
                  lastSeenAt: string;
                  lastActiveAt: string;
              }
            | undefined;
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
        if (lastSeenAt <= touchBefore) {
            this.sqlite
                .prepare(
                    "UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at <= ?",
                )
                .run(at, hash, touchBefore);
        }
        this.touchUserActivity(user.id, at, touchBefore, lastActiveAt);
        return {
            tokenHash: hash,
            recentAuthAt,
            passwordEnrolledAt: user.hasPassword ? passwordEnrolledAt : null,
            user: booleanRow(user),
        };
    }

    deleteSession(hash: string): void {
        this.sqlite
            .prepare("DELETE FROM sessions WHERE token_hash = ?")
            .run(hash);
    }

    deleteAccount(userId: number): boolean {
        return writeTransaction(this.sqlite, () => {
            this.invitations.deleteForUser(userId);
            this.sqlite
                .prepare("DELETE FROM quota_daily_usage WHERE scope = ?")
                .run(`user:${userId}`);
            return (
                this.sqlite
                    .prepare("DELETE FROM users WHERE id = ? AND enabled = 1")
                    .run(userId).changes > 0
            );
        });
    }

    markSessionRecentlyAuthenticated(hash: string, at: string): boolean {
        return (
            this.sqlite
                .prepare(
                    "UPDATE sessions SET recent_auth_at = ? WHERE token_hash = ?",
                )
                .run(at, hash).changes > 0
        );
    }

    updatePassword(
        userId: number,
        passwordHash: string,
        currentSessionHash: string,
        at: string,
    ): void {
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare(
                    `UPDATE users SET password_hash = ?, has_password = 1,
             password_enrolled_at = ?, updated_at = ? WHERE id = ?`,
                )
                .run(passwordHash, at, at, userId);
            this.sqlite
                .prepare(
                    "DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?",
                )
                .run(userId, currentSessionHash);
        });
    }

    /** Returns false when the password is the account's only sign-in method. */
    removePassword(
        userId: number,
        replacementHash: string,
        at: string,
    ): boolean {
        return (
            this.sqlite
                .prepare(
                    `UPDATE users SET password_hash = ?, has_password = 0,
             password_enrolled_at = NULL, updated_at = ?
           WHERE id = ? AND EXISTS (SELECT 1 FROM passkeys WHERE user_id = users.id)`,
                )
                .run(replacementHash, at, userId).changes > 0
        );
    }

    upgradePasswordHash(
        userId: number,
        passwordHash: string,
        at: string,
    ): void {
        this.sqlite
            .prepare(
                "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
            )
            .run(passwordHash, at, userId);
    }

    storeAuthOperation(operation: StoredAuthOperation): void {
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

    authOperation(
        idHash: string,
        sessionHash: string,
        at: string,
    ): StoredAuthOperation | null {
        const row = this.sqlite
            .prepare(
                `SELECT id_hash AS idHash, session_hash AS sessionHash, user_id AS userId,
                started_at AS startedAt, password_enrolled_at AS passwordEnrolledAt,
                passkey_ids_json AS passkeyIdsJson, expires_at AS expiresAt
         FROM auth_operations
         WHERE id_hash = ? AND session_hash = ? AND expires_at > ?`,
            )
            .get(idHash, sessionHash, at) as
            | (Omit<StoredAuthOperation, "passkeyIds"> & {
                  passkeyIdsJson: string;
              })
            | undefined;
        if (!row) {
            return null;
        }
        const { passkeyIdsJson, ...operation } = row;
        return {
            ...operation,
            passkeyIds: JSON.parse(passkeyIdsJson) as string[],
        };
    }
}
