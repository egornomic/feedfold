import assert from "node:assert/strict";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuthService, LoginSession } from "../features/auth/service.js";
import type { ReaderChanges } from "../reader-changes.js";
import { limited, publicOrigin, sessionToken } from "./session.js";

export type RequestSession = (request: FastifyRequest) => LoginSession;

export function registerAccess(
    app: FastifyInstance,
    auth: AuthService,
    readers: ReaderChanges,
    configuredOrigin?: string,
): RequestSession {
    const sessions = new WeakMap<FastifyRequest, LoginSession>();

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
            const blocked = limited(reply, auth.limitRequestsByIp(request.ip));
            if (blocked) {
                return blocked;
            }
        }
        const access = request.routeOptions.config.access ?? "account";
        if (access === "public") {
            return;
        }
        const token = sessionToken(request.headers.cookie);
        const user = auth.userForToken(token);
        if (!token || !user) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
        const browserAccount = request.headers["x-feedfold-account"];
        if (browserAccount !== undefined && browserAccount !== user.publicId) {
            return reply.code(401).send({
                error: "The signed-in account changed. Sign in again to continue.",
            });
        }
        if (browserAccount && request.method === "GET") {
            reply.header("X-Feedfold-Reader-Version", readers.version(user.id));
        }
        sessions.set(request, { user, token });
        if (access !== "recent-auth") {
            return;
        }
        const recent = auth.beginSensitiveOperation(token);
        if (!recent) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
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
