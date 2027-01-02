import assert from "node:assert/strict";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SessionRequiredError } from "../errors.js";
import type { AuthService } from "../features/auth/service.js";
import type { AuthenticatedSession } from "../features/auth/session-repository.js";
import type { ReaderChanges } from "../reader-changes.js";
import { checkLimit, publicOrigin, sessionToken } from "./session.js";

type ActiveSession = AuthenticatedSession & { token: string };
export type RequestSession = (request: FastifyRequest) => ActiveSession;

export function checkReaderAccount(publicId: string, expected: unknown) {
    if (expected !== undefined && expected !== publicId) {
        throw new SessionRequiredError(
            "The signed-in account changed. Sign in again to continue.",
        );
    }
}

function crossSiteWrite(request: FastifyRequest, configuredOrigin?: string) {
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        return false;
    }
    const { origin } = request.headers;
    return (
        (origin && origin !== publicOrigin(request, configuredOrigin).origin) ||
        request.headers["sec-fetch-site"] === "cross-site"
    );
}

export function registerAccess(
    app: FastifyInstance,
    auth: AuthService,
    readers: ReaderChanges,
    configuredOrigin?: string,
): RequestSession {
    const sessions = new WeakMap<FastifyRequest, ActiveSession>();
    // Repeated sign-in attempts must not use up a reader's requests.
    const perIp = { max: 1_000, timeWindow: 60_000 };
    const limitReader = app.createRateLimit(perIp);
    const limitAuth = app.createRateLimit(perIp);

    async function checkRequestLimit(
        path: string,
        request: FastifyRequest,
        reply: FastifyReply,
    ) {
        if (path === "/api/auth/logout") {
            return;
        }
        const authentication =
            path.startsWith("/api/auth/") ||
            path.startsWith("/api/youtube/") ||
            request.routeOptions.config.access === "recent-auth";
        const limit = authentication ? limitAuth : limitReader;
        const burst = await limit(request);
        if (!burst.isAllowed && burst.isExceeded) {
            checkLimit(reply, burst.ttlInSeconds);
        }
        // All servers share the stricter sign-in limit.
        if (authentication) {
            checkLimit(reply, auth.limits.request(request.ip));
        }
    }

    app.addHook("onRequest", async (request, reply) => {
        const path =
            request.routeOptions.url ?? request.url.split("?", 1)[0] ?? "";
        if (!path.startsWith("/api/")) {
            return;
        }
        reply.header("Cache-Control", "no-store");
        if (crossSiteWrite(request, configuredOrigin)) {
            return reply
                .code(403)
                .send({ error: "This request is not allowed." });
        }
        await checkRequestLimit(path, request, reply);
        const access = request.routeOptions.config.access ?? "account";
        if (access === "public") {
            return;
        }
        const token = sessionToken(request.headers.cookie);
        const verified = auth.sessions.verify(token);
        if (!token || !verified) {
            throw new SessionRequiredError();
        }
        const { user } = verified;
        const browserAccount = request.headers["x-feedfold-account"];
        checkReaderAccount(user.publicId, browserAccount);
        if (browserAccount && request.method === "GET") {
            reply.header("X-Feedfold-Reader-Version", readers.version(user.id));
        }
        sessions.set(request, { ...verified, token });
        if (access !== "recent-auth") {
            return;
        }
        const recent = auth.sessions.beginSensitiveOperation(verified);
        if (!recent.required) {
            return;
        }
        return reply.code(428).send({
            error: "Authenticate again to continue.",
            code: "RECENT_AUTH_REQUIRED",
            operationId: recent.operationId,
        });
    });

    return (request) => {
        const session = sessions.get(request);
        assert(session, "This route requires an authenticated session");
        return session;
    };
}
