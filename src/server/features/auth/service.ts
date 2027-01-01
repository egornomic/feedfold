import { createHmac, randomBytes } from "node:crypto";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import {
    DEFAULT_FEED_POLL_INTERVAL_MINUTES,
    normalizeFeedPollInterval,
} from "../../../shared/reading-options.js";
import type { RegistrationMode } from "../../../shared/types.js";
import { OperationForbiddenError } from "../../errors.js";
import { QuotaExceededError } from "../../quota.js";
import { now } from "../../sqlite.js";
import { Invitations } from "./invitations.js";
import { AuthLimits, type AuthRateLimitOptions } from "./limits.js";
import {
    newPasskeyOptions,
    Passkeys,
    verifyNewPasskey,
    type WebAuthnContext,
} from "./passkeys.js";
import { hashPassword, needsRehash, verifyPassword } from "./password.js";
import type { AuthRepository, Signup } from "./repository.js";
import {
    AuthSessions,
    challengeExpiry,
    type LoginSession,
    lastSignInMethodError,
    newSession,
    tokenHash,
} from "./sessions.js";

const ACCOUNT_LIMIT_MESSAGE =
    "This feedfold server is not accepting more accounts.";

export interface AuthOptions {
    registrationMode?: RegistrationMode;
    maxAccounts?: number;
    recentAuthenticationSeconds?: number;
    rateLimits?: Partial<AuthRateLimitOptions>;
}

export class AuthService {
    private readonly maxAccounts: number | undefined;
    readonly registrationMode: RegistrationMode;
    readonly sessions: AuthSessions;
    readonly passkeys: Passkeys;
    readonly limits: AuthLimits;
    readonly invitations: Invitations;
    private readonly dummyPasswordHash: Promise<string>;

    constructor(
        private readonly repository: AuthRepository,
        private readonly defaultPollIntervalMinutes = DEFAULT_FEED_POLL_INTERVAL_MINUTES,
        options: AuthOptions = {},
    ) {
        this.maxAccounts = options.maxAccounts;
        this.registrationMode = options.registrationMode ?? "open";
        this.sessions = new AuthSessions(
            repository,
            options.recentAuthenticationSeconds,
        );
        this.passkeys = new Passkeys(repository, this.sessions);
        const secret = repository.authHashSecret();
        const hash = (namespace: string, value: string) =>
            createHmac("sha256", secret)
                .update(`${namespace}\0${value}`)
                .digest("base64url");
        this.limits = new AuthLimits(repository, hash, options.rateLimits);
        this.invitations = new Invitations(
            repository.invitations,
            this.registrationMode === "invite",
            (code) => hash("invitation", code),
        );
        this.dummyPasswordHash = hashPassword(
            randomBytes(32).toString("base64url"),
        );
    }

    registrationAvailable(): boolean {
        return (
            this.registrationMode !== "closed" &&
            this.repository.registrationStatus(this.maxAccounts) === "available"
        );
    }

    assertRegistrationAvailable(): void {
        const status = this.repository.registrationStatus(this.maxAccounts);
        if (status === "quota") {
            throw new QuotaExceededError(ACCOUNT_LIMIT_MESSAGE);
        }
        if (this.registrationMode === "closed" || status === "full") {
            throw new OperationForbiddenError(
                "Account creation is closed on this server.",
            );
        }
    }

    private registrationInvite(inviteHash: string | null): string | null {
        this.assertRegistrationAvailable();
        if (this.registrationMode === "open") {
            return null;
        }
        if (!this.repository.invitations.available(inviteHash, now())) {
            this.inviteUnavailable();
        }
        return inviteHash;
    }

    private inviteUnavailable(): never {
        throw new OperationForbiddenError(
            "This invite is invalid or no longer available. Ask for a new invite.",
        );
    }

    private finishRegistration(
        signup: Signup,
        passwordHash: string,
        inviteHash: string | null,
    ): LoginSession | null {
        const { token, stored } = newSession();
        const result = this.repository.registerUserWithSession({
            signup,
            passwordHash,
            inviteHash,
            pollIntervalMinutes: normalizeFeedPollInterval(
                this.defaultPollIntervalMinutes,
            ),
            session: stored,
            maxAccounts: this.maxAccounts,
        });
        if (result.status === "quota") {
            throw new QuotaExceededError(ACCOUNT_LIMIT_MESSAGE);
        }
        if (result.status === "invite-unavailable") {
            return this.inviteUnavailable();
        }
        return result.status === "created"
            ? { token, user: result.user }
            : null;
    }

    async register(
        username: string,
        password: string,
        inviteCode?: string,
    ): Promise<LoginSession | null> {
        const inviteHash = this.registrationInvite(
            this.invitations.hashCode(inviteCode),
        );
        return this.finishRegistration(
            {
                kind: "password",
                username: username.trim(),
            },
            await hashPassword(password),
            inviteHash,
        );
    }

    async passkeySignupOptions(
        username: string,
        context: WebAuthnContext,
        inviteCode?: string,
    ) {
        const inviteHash = this.registrationInvite(
            this.invitations.hashCode(inviteCode),
        );
        const trimmedUsername = username.trim();
        const userHandle = randomBytes(32);
        const options = await newPasskeyOptions(
            context,
            trimmedUsername,
            userHandle,
        );
        const registrationId = randomBytes(32).toString("base64url");
        const stored = this.repository.storePendingRegistration(
            {
                idHash: tokenHash(registrationId),
                inviteHash,
                username: trimmedUsername,
                webauthnUserId: userHandle,
                challenge: options.challenge,
                origin: context.origin,
                rpId: context.rpId,
                expiresAt: challengeExpiry(),
            },
            this.maxAccounts,
        );
        if (stored === "invite-unavailable") {
            return this.inviteUnavailable();
        }
        return stored === "stored" ? { registrationId, options } : null;
    }

    async completePasskeySignup(
        registrationId: string,
        response: RegistrationResponseJSON,
    ): Promise<LoginSession | null> {
        const idHash = tokenHash(registrationId);
        const pending = this.repository.pendingRegistration(idHash, now());
        if (!pending) {
            return null;
        }
        const inviteHash = this.registrationInvite(pending.inviteHash);
        const passkey = await verifyNewPasskey(pending, response);
        if (!passkey) {
            return null;
        }
        return this.finishRegistration(
            { kind: "passkey", idHash, passkey },
            await this.dummyPasswordHash,
            inviteHash,
        );
    }

    async login(
        username: string,
        password: string,
    ): Promise<LoginSession | null> {
        const row = this.repository.findEnabledUser(username.trim());
        const storedHash = row?.hasPassword
            ? row.passwordHash
            : await this.dummyPasswordHash;
        if (
            !(await verifyPassword(password, storedHash)) ||
            !row?.hasPassword
        ) {
            return null;
        }
        if (needsRehash(row.passwordHash)) {
            this.repository.upgradePasswordHash(
                row.id,
                await hashPassword(password),
                now(),
            );
        }
        return this.sessions.create(row);
    }

    async setPassword(
        userId: number,
        currentSessionToken: string,
        password: string,
    ): Promise<void> {
        this.repository.updatePassword(
            userId,
            await hashPassword(password),
            tokenHash(currentSessionToken),
            now(),
        );
    }

    async removePassword(userId: number): Promise<void> {
        const removed = this.repository.removePassword(
            userId,
            await hashPassword(randomBytes(32).toString("base64url")),
            now(),
        );
        if (!removed) {
            throw lastSignInMethodError();
        }
    }
}
