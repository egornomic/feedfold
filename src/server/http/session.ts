import type { FastifyReply, FastifyRequest } from "fastify";
import { SESSION_SECONDS } from "../features/auth/sessions.js";

const SESSION_COOKIE = "feedfold_session";

export function sessionToken(cookieHeader: string | undefined): string | null {
    if (!cookieHeader) {
        return null;
    }
    for (const part of cookieHeader.split(";")) {
        const [name, ...value] = part.trim().split("=");
        if (name === SESSION_COOKIE) {
            return value.join("=") || null;
        }
    }
    return null;
}

export function sessionCookie(token: string | null, secure: boolean): string {
    return `${SESSION_COOKIE}=${token ?? ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_SECONDS : 0}; Priority=High${secure ? "; Secure" : ""}`;
}

export function publicOrigin(
    request: FastifyRequest,
    configuredOrigin: string | undefined,
): URL {
    if (configuredOrigin) {
        return new URL(configuredOrigin);
    }
    return new URL(
        `${request.protocol}://${request.headers.host ?? request.hostname}`,
    );
}

export function secureRequest(
    request: FastifyRequest,
    configuredOrigin: string | undefined,
): boolean {
    return publicOrigin(request, configuredOrigin).protocol === "https:";
}

export function limited(
    reply: FastifyReply,
    retryAfter: number | null,
): FastifyReply | null {
    if (retryAfter === null) {
        return null;
    }
    return reply.header("Retry-After", retryAfter).code(429).send({
        error: "Too many attempts. Try again when the cooldown ends.",
    });
}
