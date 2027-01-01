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
    AuthenticatedSession,
    AuthRepository,
    StoredSession,
    StoredUser,
} from "./repository.js";

export interface LoginSession {
    token: string;
    user: AuthenticatedSession["user"];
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

export function authenticatedUser(
    user: StoredUser,
): AuthenticatedSession["user"] {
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

    verify(token: string | null): AuthenticatedSession | null {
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

    end(token: string): void {
        this.repository.deleteSession(tokenHash(token));
    }

    beginSensitiveOperation(
        session: AuthenticatedSession,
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
        session: AuthenticatedSession,
        operationId: string,
        password: string,
    ): Promise<boolean> {
        const operation = this.repository.authOperation(
            tokenHash(operationId),
            session.tokenHash,
            now(),
        );
        if (!operation?.passwordEnrolledAt) {
            return false;
        }
        const user = this.repository.findEnabledUser(session.user.id);
        if (
            !user?.hasPassword ||
            user.passwordEnrolledAt !== operation.passwordEnrolledAt ||
            !(await verifyPassword(password, user.passwordHash))
        ) {
            return false;
        }
        return this.repository.markSessionRecentlyAuthenticated(
            session.tokenHash,
            now(),
        );
    }
}
