import type Sqlite from "better-sqlite3";
import type { FeedPollIntervalMinutes } from "../../../shared/feed-options.js";
import { AccountActivity } from "../../account-activity.js";
import type { QuotaService } from "../../quota.js";
import { toBoolean, writeTransaction } from "../../sqlite.js";
import { InvitationRepository } from "./invitation-repository.js";
import { type NewPasskey, PasskeyRepository } from "./passkey-repository.js";
import { SessionRepository, type StoredSession } from "./session-repository.js";
import {
    type AccountUser,
    accountCounts,
    createUser,
    type StoredUser,
} from "./users.js";

interface StoredPendingRegistration {
    inviteHash: string | null;
    idHash: string;
    username: string;
    webauthnUserId: Buffer;
    challenge: string;
    origin: string;
    rpId: string;
    expiresAt: string;
}

export type Signup =
    | { kind: "password"; username: string }
    | { kind: "passkey"; idHash: string; passkey: NewPasskey };

interface Registration {
    signup: Signup;
    passwordHash: string;
    session: StoredSession;
    maxAccounts: number | undefined;
    inviteHash: string | null;
}

type StoredRegistrationResult =
    | { status: "created"; user: AccountUser }
    | { status: "unavailable" | "quota" }
    | { status: "invite-unavailable" };

type StorePendingRegistrationResult =
    "stored" | "unavailable" | "invite-unavailable";

export class AuthRepository {
    readonly activity: AccountActivity;
    readonly sessions: SessionRepository;
    readonly invitations: InvitationRepository;
    readonly passkeys: PasskeyRepository;
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly quotas: QuotaService,
        private readonly pollIntervalMinutes: FeedPollIntervalMinutes,
        private readonly registeredAccounts: number | null,
    ) {
        this.invitations = new InvitationRepository(sqlite);
        this.passkeys = new PasskeyRepository(sqlite);
        this.activity = new AccountActivity(sqlite);
        this.sessions = new SessionRepository(sqlite, this.activity);
    }

    authHashSecret(): Buffer {
        return this.sqlite
            .prepare(
                "SELECT value FROM auth_secrets WHERE name = 'limiter-hmac'",
            )
            .pluck()
            .get() as Buffer;
    }

    registrationStatus(
        maxActiveAccounts = this.registeredAccounts ?? 1,
    ): "available" | "full" | "quota" {
        if (maxActiveAccounts <= 0) {
            return "full";
        }
        const { active, registered } = accountCounts(this.sqlite);
        if (
            this.registeredAccounts !== null &&
            registered >= this.registeredAccounts
        ) {
            return "quota";
        }
        return active < maxActiveAccounts ? "available" : "full";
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
            const capacity = this.registrationStatus(maxAccounts);
            if (capacity === "quota") {
                return { status: "quota" };
            }
            this.quotas.assertGlobalStorage();
            const account =
                signup.kind === "passkey"
                    ? this.consumeRegistration(signup.idHash, session.createdAt)
                    : signup;
            if (
                !account ||
                capacity === "full" ||
                this.usernameTaken(account.username) ||
                (signup.kind === "passkey" &&
                    this.passkeys.exists(signup.passkey.id))
            ) {
                return { status: "unavailable" };
            }
            const user = createUser(this.sqlite, {
                ...account,
                passwordHash: registration.passwordHash,
                pollIntervalMinutes: this.pollIntervalMinutes,
                hasPassword: signup.kind === "password",
                at: session.createdAt,
            });
            if (signup.kind === "passkey") {
                this.passkeys.insert(user.id, signup.passkey);
            }
            this.invitations.redeem(inviteHash, user.publicId);
            this.sessions.insert(user.id, session);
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
        maxAccounts: number | undefined,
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
            .prepare<
                [string | number],
                Omit<StoredUser, "hasPassword"> & { hasPassword: number }
            >(
                `SELECT id, public_id AS publicId, username, password_hash AS passwordHash,
                has_password AS hasPassword, password_enrolled_at AS passwordEnrolledAt,
                webauthn_user_id AS webauthnUserId
         FROM users WHERE ${condition} AND enabled = 1`,
            )
            .get(identifier);
        return row ? { ...row, hasPassword: toBoolean(row.hasPassword) } : null;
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
}
