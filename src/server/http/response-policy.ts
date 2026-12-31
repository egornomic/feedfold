import type { FastifyInstance } from "fastify";

const responsePolicies = {
    application: {
        "Content-Security-Policy": [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: http: https:",
            "media-src 'self' blob: http: https:",
            "font-src 'self' data:",
            "connect-src 'self'",
            "frame-src 'self' https://www.youtube.com",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        ].join("; "),
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Frame-Options": "DENY",
    },
    webFeedSnapshot: {
        "Content-Security-Policy": [
            "default-src 'none'",
            "script-src 'unsafe-inline'",
            "style-src 'unsafe-inline'",
            "img-src data: blob:",
            "font-src data:",
            "media-src 'none'",
            "connect-src 'none'",
            "frame-src 'none'",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-ancestors 'self'",
        ].join("; "),
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "SAMEORIGIN",
        "Cross-Origin-Resource-Policy": "same-origin",
    },
};

declare module "fastify" {
    interface FastifyContextConfig {
        responsePolicy?: keyof typeof responsePolicies;
    }
}

// Offline navigation also uses the public entry document.
const indexablePages = new Set([
    "/",
    "/index.html",
    "/privacy",
    "/terms",
    "/demo/",
    "/demo/index.html",
]);
export function registerResponsePolicy(
    app: FastifyInstance,
    publicOrigin?: string,
) {
    app.addHook("onSend", async (request, reply) => {
        const pathname = request.url.split("?", 1)[0] ?? "/";
        if (
            String(reply.getHeader("Content-Type")).startsWith("text/html") &&
            !indexablePages.has(pathname)
        ) {
            reply.header("X-Robots-Tag", "noindex");
        }
        reply.headers(
            responsePolicies[
                request.routeOptions.config.responsePolicy ?? "application"
            ],
        );
        if (request.routeOptions.url?.startsWith("/api/youtube")) {
            reply.header("Referrer-Policy", "no-referrer");
        }
        reply.header(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self)",
        );
        reply.header("X-Content-Type-Options", "nosniff");
        if (
            request.protocol === "https" ||
            publicOrigin?.startsWith("https://")
        ) {
            reply.header(
                "Strict-Transport-Security",
                "max-age=31536000; includeSubDomains",
            );
        }
    });
}
