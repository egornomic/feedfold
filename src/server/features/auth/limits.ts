import type { RequestLimit } from "../../request-limits.js";
import type { AuthRepository } from "./repository.js";

export interface AuthRateLimitOptions {
    requestsPerIp: RequestLimit;
    registrationPerIp: RequestLimit;
    registrationGlobal: RequestLimit;
    loginPerIp: RequestLimit;
    loginPerAccount: RequestLimit;
    stepUp: RequestLimit;
}

const DEFAULT_RATE_LIMITS: AuthRateLimitOptions = {
    requestsPerIp: { attempts: 120, windowMs: 60_000 },
    registrationPerIp: { attempts: 5, windowMs: 60 * 60_000 },
    registrationGlobal: { attempts: 20, windowMs: 60 * 60_000 },
    loginPerIp: { attempts: 50, windowMs: 15 * 60_000 },
    loginPerAccount: { attempts: 10, windowMs: 15 * 60_000 },
    stepUp: { attempts: 10, windowMs: 15 * 60_000 },
};

export class AuthLimits {
    private readonly limits: AuthRateLimitOptions;
    constructor(
        private readonly repository: AuthRepository,
        private readonly hash: (namespace: string, value: string) => string,
        overrides: Partial<AuthRateLimitOptions> = {},
    ) {
        this.limits = { ...DEFAULT_RATE_LIMITS, ...overrides };
    }

    request(ip: string) {
        return this.repository.requestLimits.consume(
            this.hash("auth-ip", ip),
            this.limits.requestsPerIp,
        );
    }

    registration(ip: string) {
        const { requestLimits } = this.repository;
        return (
            requestLimits.consume(
                this.hash("registration-ip", ip),
                this.limits.registrationPerIp,
            ) ??
            requestLimits.consume(
                this.hash("registration-global", "deployment"),
                this.limits.registrationGlobal,
            )
        );
    }

    private accountKey(username: string) {
        return this.hash(
            "login-account",
            username.trim().toLocaleLowerCase("en-US"),
        );
    }

    login(ip: string, username?: string) {
        return (
            this.repository.requestLimits.consume(
                this.hash("login-ip", ip),
                this.limits.loginPerIp,
            ) ?? (username === undefined ? null : this.account(username))
        );
    }

    private account(username: string) {
        return this.repository.requestLimits.consume(
            this.accountKey(username),
            this.limits.loginPerAccount,
        );
    }

    passkeyAccount(credentialId: string) {
        const passkey = this.repository.passkeys.find(credentialId);
        return passkey ? this.account(passkey.username) : null;
    }

    loginSucceeded(ip: string, username: string) {
        this.repository.requestLimits.refund(this.hash("login-ip", ip));
        this.repository.requestLimits.clear(this.accountKey(username));
    }

    stepUp(token: string) {
        return this.repository.requestLimits.consume(
            this.hash("step-up-session", token),
            this.limits.stepUp,
        );
    }

    stepUpSucceeded(token: string) {
        this.repository.requestLimits.clear(
            this.hash("step-up-session", token),
        );
    }
}
