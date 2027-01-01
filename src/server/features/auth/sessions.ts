import { createHash, randomBytes } from "node:crypto";
import {
    accountActivityCutoff,
    accountActivityTouchBefore,
} from "../../account-activity.js";
import { ApplicationApiError } from "../../errors.js";
import { SESSION_SECONDS } from "../../service-policy.js";
import { now } from "../../sqlite.js";
import { verifyPassword } from "./password.js";
import type {
    AuthRepository,
    StoredSession,
    StoredUser,
} from "./repository.js";

export interface LoginSession {
    token: string;
    user: AuthenticatedUser;
}

export interface AuthenticatedUser {
    id: number;
    publicId: string;
    username: string;
    hasPassword: boolean;
}

interface VerifiedSession {
    user: AuthenticatedUser;
    tokenHash: string;
    recentAuthAt: string | null;
    passwordEnrolledAt: string | null;
}

export function tokenHash(token: string): string {
    return createHash("sha256").update(token).digest("base64url");
}

export function lastSignInMethodError(): ApplicationApiError {
    return new ApplicationApiError(
        409,
        "Add another passkey or a password first. This is the only way to sign in to your account.",
        "LAST_SIGN_IN_METHOD",
    );
}

export function authenticatedUser(user: StoredUser): AuthenticatedUser {
    return {
        id: user.id,
        publicId: user.publicId,
        username: user.username,
        hasPassword: user.hasPassword,
    };
}

export function challengeExpiry() {
    return new Date(Date.now() + 5 * 60_000).toISOString();
}

export function newSession(): { token: string; stored: StoredSession } {
    const token = randomBytes(32).toString("base64url");
    const createdAt = now();
    return {
        token,
        stored: {
            tokenHash: tokenHash(token),
            createdAt,
            lastSeenAt: createdAt,
            recentAuthAt: createdAt,
            expiresAt: new Date(
                Date.now() + SESSION_SECONDS * 1_000,
            ).toISOString(),
        },
    };
}

export class AuthSessions {
    constructor(
        private readonly repository: AuthRepository,
        private readonly recentAuthenticationSeconds = 5 * 60,
    ) {
        const current = now();
        repository.deleteExpiredSessions(
            current,
            accountActivityCutoff(current),
        );
    }

    create(user: StoredUser): LoginSession {
        const { token, stored } = newSession();
        this.repository.insertSession(user.id, stored);
        return { token, user: authenticatedUser(user) };
    }

    private sessionForToken(token: string | null) {
        if (!token) {
            return null;
        }
        const current = now();
        return this.repository.sessionForTokenHash(
            tokenHash(token),
            current,
            accountActivityCutoff(current),
            accountActivityTouchBefore(current),
        );
    }

    verify(token: string | null): VerifiedSession | null {
        const session = this.sessionForToken(token);
        if (!session) {
            return null;
        }
        const { user, tokenHash, recentAuthAt } = session;
        return {
            user: authenticatedUser(user),
            tokenHash,
            recentAuthAt,
            passwordEnrolledAt: user.hasPassword
                ? user.passwordEnrolledAt
                : null,
        };
    }

    end(token: string | null): void {
        if (token) {
            this.repository.deleteSession(tokenHash(token));
        }
    }

    beginSensitiveOperation(
        session: VerifiedSession,
    ): { required: false } | { required: true; operationId: string } {
        const recentCutoff =
            Date.now() - this.recentAuthenticationSeconds * 1_000;
        if (
            session.recentAuthAt &&
            new Date(session.recentAuthAt).getTime() >= recentCutoff
        ) {
            return { required: false };
        }
        const operationId = randomBytes(32).toString("base64url");
        const startedAt = now();
        this.repository.storeAuthOperation({
            idHash: tokenHash(operationId),
            sessionHash: session.tokenHash,
            userId: session.user.id,
            startedAt,
            passwordEnrolledAt: session.passwordEnrolledAt,
            passkeyIds: this.repository.passkeys
                .list(session.user.id)
                .map(({ id }) => id),
            expiresAt: challengeExpiry(),
        });
        return { required: true, operationId };
    }

    async stepUpWithPassword(
        token: string,
        operationId: string,
        password: string,
    ): Promise<boolean> {
        const session = this.sessionForToken(token);
        if (!session) {
            return false;
        }
        const operation = this.repository.authOperation(
            tokenHash(operationId),
            session.tokenHash,
            now(),
        );
        if (
            !operation ||
            !session.user.hasPassword ||
            !session.user.passwordEnrolledAt ||
            session.user.passwordEnrolledAt !== operation.passwordEnrolledAt ||
            !(await verifyPassword(password, session.user.passwordHash))
        ) {
            return false;
        }
        return this.repository.markSessionRecentlyAuthenticated(
            session.tokenHash,
            now(),
        );
    }
}
