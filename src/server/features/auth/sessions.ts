import { createHash, randomBytes } from "node:crypto";
import { accountActivityCutoff } from "../../account-activity.js";
import { ApplicationApiError } from "../../errors.js";
import { SESSION_IDLE_DAYS, SESSION_SECONDS } from "../../service-policy.js";
import { now } from "../../sqlite.js";
import { verifyPassword } from "./password.js";
import type { AuthRepository } from "./repository.js";
import type {
    AuthenticatedSession,
    StoredSession,
} from "./session-repository.js";
import type { AccountUser } from "./users.js";

export interface LoginSession {
    token: string;
    user: AccountUser;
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
            expiresAt: new Date(
                Date.parse(createdAt) + SESSION_SECONDS * 1_000,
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
        repository.sessions.deleteExpired(
            current,
            accountActivityCutoff(current, SESSION_IDLE_DAYS),
        );
    }

    create({ id, publicId, username, hasPassword }: AccountUser): LoginSession {
        const { token, stored } = newSession();
        this.repository.sessions.insert(id, stored);
        return { token, user: { id, publicId, username, hasPassword } };
    }

    verify(token: string | null): AuthenticatedSession | null {
        if (!token) {
            return null;
        }
        const current = now();
        return this.repository.sessions.verifyAndTouch(
            tokenHash(token),
            current,
            accountActivityCutoff(current, SESSION_IDLE_DAYS),
        );
    }

    end(token: string): void {
        this.repository.sessions.delete(tokenHash(token));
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
        this.repository.sessions.storeOperation({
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
        const operation = this.repository.sessions.operation(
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
        return this.repository.sessions.markRecentlyAuthenticated(
            session.tokenHash,
            now(),
        );
    }
}
