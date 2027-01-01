import assert from "node:assert/strict";
import type { FastifyInstance, FastifyRequest } from "fastify";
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

export function registerAccess(
    app: FastifyInstance,
    auth: AuthService,
    readers: ReaderChanges,
    configuredOrigin?: string,
): RequestSession {
    const sessions = new WeakMap<FastifyRequest, ActiveSession>();

    app.addHook("onRequest", async (request, reply) => {
        const path =
            request.routeOptions.url ?? request.url.split("?", 1)[0] ?? "";
        if (!path.startsWith("/api/")) {
            return;
        }
        reply.header("Cache-Control", "no-store");
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
            const origin = request.headers.origin;
            if (
                (origin &&
                    origin !==
                        publicOrigin(request, configuredOrigin).origin) ||
                request.headers["sec-fetch-site"] === "cross-site"
            ) {
                return reply
                    .code(403)
                    .send({ error: "This request is not allowed." });
            }
        }
        // Apply the shared budget before session or passkey work. A user can always sign out.
        if (path.startsWith("/api/auth/") && path !== "/api/auth/logout") {
            checkLimit(reply, auth.limits.request(request.ip));
        }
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
