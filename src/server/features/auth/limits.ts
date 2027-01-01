import type { RequestLimit, RequestLimits } from "../../request-limits.js";
import type { PasskeyRepository } from "./passkey-repository.js";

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
        private readonly requests: RequestLimits,
        private readonly passkeys: PasskeyRepository,
        private readonly hash: (namespace: string, value: string) => string,
        overrides: Partial<AuthRateLimitOptions> = {},
    ) {
        this.limits = { ...DEFAULT_RATE_LIMITS, ...overrides };
    }

    request(ip: string) {
        return this.requests.consume(
            this.hash("auth-ip", ip),
            this.limits.requestsPerIp,
            "burst",
        );
    }

    registration(ip: string) {
        return (
            this.requests.consume(
                this.hash("registration-ip", ip),
                this.limits.registrationPerIp,
            ) ??
            this.requests.consume(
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
            this.requests.consume(
                this.hash("login-ip", ip),
                this.limits.loginPerIp,
            ) ?? (username === undefined ? null : this.account(username))
        );
    }

    private account(username: string) {
        return this.requests.consume(
            this.accountKey(username),
            this.limits.loginPerAccount,
        );
    }

    passkeyAccount(credentialId: string) {
        const passkey = this.passkeys.find(credentialId);
        return passkey ? this.account(passkey.username) : null;
    }

    loginSucceeded(ip: string, username: string) {
        this.requests.refund(this.hash("login-ip", ip));
        this.requests.clear(this.accountKey(username));
    }

    stepUp(token: string) {
        return this.requests.consume(
            this.hash("step-up-session", token),
            this.limits.stepUp,
        );
    }

    stepUpSucceeded(token: string) {
        this.requests.clear(this.hash("step-up-session", token));
    }
}
