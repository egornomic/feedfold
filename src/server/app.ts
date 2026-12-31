import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import Fastify, {
    type FastifyInstance,
    type FastifyReply,
    type FastifyRequest,
    type FastifyServerOptions,
    LogController,
} from "fastify";
import type { ApiInput } from "../shared/api/operations.js";
import { ACCOUNT_PATHS, matchAppRoute } from "../shared/app-routes.js";
import {
    readerMutationRoutes,
    sharedReaderStateRoutes,
} from "../shared/reader-mutations.js";
import { socialUrlMetadata } from "../shared/social-metadata.js";
import { applicationError } from "./application-error.js";
import {
    ApplicationService,
    type ApplicationServices,
} from "./application-service.js";
import { aiRoutes } from "./features/ai/routes.js";
import { articleRoutes } from "./features/articles/routes.js";
import { authRoutes, limited } from "./features/auth/routes.js";
import { type AuthService, sessionToken } from "./features/auth/service.js";
import { bootstrapRoutes } from "./features/bootstrap/routes.js";
import { feedRoutes } from "./features/feeds/routes.js";
import { folderRoutes } from "./features/folders/routes.js";
import { opmlRoutes } from "./features/opml/routes.js";
import { refreshRoutes } from "./features/refresh/routes.js";
import { ruleRoutes } from "./features/rules/routes.js";
import { settingsRoutes } from "./features/settings/routes.js";
import { youtubeRoutes } from "./features/youtube/routes.js";
import type { YouTubeService } from "./features/youtube/service.js";
import { compressResponse } from "./http/compression.js";
import { registerOperationalLogging } from "./http/logging.js";
import { responsePolicies } from "./http/response-policy.js";
import { browserDeviceId } from "./http/routes.js";
import { registerFiles, sendFile } from "./http/static-files.js";

interface AppServices extends ApplicationServices {
    authService: AuthService;
    youtubeService?: YouTubeService;
    staticDir?: string;
    demoDir?: string;
    logger?: FastifyServerOptions["logger"];
    publicOrigin?: string;
}

export async function createApp(
    services: AppServices,
): Promise<FastifyInstance> {
    // Offline navigation also uses the public entry document.
    const indexablePages = new Set(["/", "/index.html", "/privacy", "/terms"]);
    const app = Fastify({
        logger: services.logger ?? false,
        logController: new LogController({ disableRequestLogging: true }),
        bodyLimit: 10 * 1024 * 1024,
        trustProxy: ["loopback", "linklocal", "uniquelocal"],
    });
    registerOperationalLogging(app);
    app.addHook("onSend", compressResponse);
    const { aiService: ai, xMediaService: xMedia } = services;
    const application = new ApplicationService(services);
    const requestUsers = new WeakMap<
        FastifyRequest,
        { id: number; username: string }
    >();
    const userId = (request: FastifyRequest): number => {
        const user = requestUsers.get(request);
        assert(user, "Authenticated user is missing");
        return user.id;
    };

    const notifyReaders = (
        request: FastifyRequest,
        change?: ApiInput<"updateArticleState">,
    ) => {
        const reader = request.headers["x-feedfold-reader"];
        services.refreshService.notifyDataChanged(
            userId(request),
            typeof reader === "string" ? reader : undefined,
            change,
        );
    };
    const mutationRoutes = new Set<string>([
        ...Object.values(readerMutationRoutes),
        ...Object.values(sharedReaderStateRoutes),
    ]);
    app.addHook("onResponse", async (request, reply) => {
        const account = requestUsers.get(request);
        if (
            account &&
            reply.statusCode >= 200 &&
            reply.statusCode < 300 &&
            mutationRoutes.has(`${request.method} ${request.routeOptions.url}`)
        ) {
            notifyReaders(request);
        }
    });

    app.setErrorHandler((error, request, reply) => {
        const known = applicationError(error);
        if (known) {
            reply.code(known.status).send({
                error: known.message,
                ...(known.code ? { code: known.code } : {}),
            });
            return;
        }
        request.log.error(
            { event: "request_handler_failed" },
            "request handler failed",
        );
        reply.code(500).send({
            error: "The server could not complete the request. Try again.",
        });
    });

    app.get("/health", async () => {
        services.database.connection.prepare("SELECT 1").get();
        return { status: "ok" };
    });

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
            services.publicOrigin?.startsWith("https://")
        ) {
            reply.header(
                "Strict-Transport-Security",
                "max-age=31536000; includeSubDomains",
            );
        }
    });

    app.addHook("onRequest", async (request, reply) => {
        const path =
            request.routeOptions.url ?? request.url.split("?", 1)[0] ?? "";
        if (!path.startsWith("/api/")) {
            return;
        }
        reply.header("Cache-Control", "no-store");
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
            const expectedOrigin =
                services.publicOrigin ??
                `${request.protocol}://${request.headers.host ?? request.hostname}`;
            if (
                request.headers.origin &&
                request.headers.origin !== new URL(expectedOrigin).origin
            ) {
                return reply
                    .code(403)
                    .send({ error: "This request is not allowed." });
            }
            if (request.headers["sec-fetch-site"] === "cross-site") {
                return reply
                    .code(403)
                    .send({ error: "This request is not allowed." });
            }
        }
        // Apply the shared budget before session or passkey work. A user can always sign out.
        if (path.startsWith("/api/auth/") && path !== "/api/auth/logout") {
            const blocked = limited(
                reply,
                services.authService.limitRequestsByIp(request.ip),
            );
            if (blocked) {
                return blocked;
            }
        }
        const access = request.routeOptions.config.access ?? "account";
        if (access === "public") {
            return;
        }
        const user = services.authService.userForToken(
            sessionToken(request.headers.cookie),
        );
        if (!user) {
            return reply.code(401).send({ error: "Sign in to continue." });
        }
        const browserAccount = request.headers["x-feedfold-account"];
        if (browserAccount !== undefined && browserAccount !== user.publicId) {
            return reply.code(401).send({
                error: "The signed-in account changed. Sign in again to continue.",
            });
        }
        if (browserAccount && request.method === "GET") {
            reply.header(
                "X-Feedfold-Reader-Version",
                services.refreshService.readerVersion(user.id),
            );
        }
        if (request.method === "POST" && path === "/api/auth/logout") {
            ai.deleteDeviceKeys(user.id, browserDeviceId(request));
        }
        requestUsers.set(request, user);
        if (access !== "recent-auth") {
            return;
        }
        const recent = services.authService.beginSensitiveOperation(
            sessionToken(request.headers.cookie),
        );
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

    // biome-ignore-start lint/nursery/noMisusedPromises: Fastify awaits async plugins.
    await app.register(youtubeRoutes, {
        youtube: services.youtubeService,
        userId,
        authService: services.authService,
        publicOrigin: services.publicOrigin,
    });
    if (services.youtubeService) {
        const youtube = services.youtubeService;
        app.addHook("onReady", async () => youtube.start());
        app.addHook("onClose", async () => youtube.stop());
    }
    await app.register(authRoutes, {
        readerVersion: (id: number) =>
            services.refreshService.readerVersion(id),
        beforeDeleteAccount: async (id: number) => {
            try {
                await services.youtubeService?.disconnect(id, true);
            } catch {
                app.log.warn(
                    { event: "youtube_revocation_failed" },
                    "Google access could not be revoked; local account deletion will continue",
                );
            }
        },
        authService: services.authService,
        ...(services.publicOrigin === undefined
            ? {}
            : { configuredOrigin: services.publicOrigin }),
    });
    await app.register(bootstrapRoutes, {
        application,
        userId,
    });
    await app.register(articleRoutes, {
        articles: services.database.articles,
        notifyReaders,
        application,
        ai,
        xMedia,
        userId,
    });
    await app.register(feedRoutes, {
        feeds: services.database.feeds,
        application,
        ...(services.webFeedService === undefined
            ? {}
            : { webFeedService: services.webFeedService }),
        userId,
    });
    await app.register(folderRoutes, {
        folders: services.database.folders,
        userId,
    });
    await app.register(ruleRoutes, { rules: services.database.rules, userId });
    await app.register(settingsRoutes, {
        settings: services.database.settings,
        userId,
    });
    await app.register(aiRoutes, { ai, userId });
    await app.register(refreshRoutes, {
        application,
        refreshService: services.refreshService,
        authService: services.authService,
        userId,
    });
    await app.register(opmlRoutes, {
        opml: services.database.opml,
        application,
        userId,
    });

    // biome-ignore-end lint/nursery/noMisusedPromises: End of async plugin registrations.

    const { staticDir } = services;
    if (staticDir && existsSync(join(staticDir, "index.html"))) {
        const homepagePath = join(staticDir, "index.html");
        const demoDir =
            services.demoDir && existsSync(join(services.demoDir, "index.html"))
                ? services.demoDir
                : undefined;
        const metadata = [
            services.publicOrigin &&
                socialUrlMetadata(`${services.publicOrigin}/`),
            demoDir && '<meta name="feedfold-demo" content="/demo/">',
        ]
            .filter(Boolean)
            .join("\n");
        const preloadsPath = join(staticDir, ".landing-preloads");
        const signedOut = '<meta name="feedfold-signed-out" content="true">';
        const coverHead = [
            signedOut,
            existsSync(preloadsPath) && (await readFile(preloadsPath, "utf8")),
        ]
            .filter(Boolean)
            .join("\n");
        const sessionPreload =
            '<link rel="preload" href="/api/auth/session" as="fetch" crossorigin>';
        const sendHomepage = async (reply: FastifyReply) => {
            // The worker saves /index.html for all routes and accounts.
            // Let the cached app check once. WebKit repeats a preloaded check.
            const route = reply.request.routeOptions.url;
            let head = "";
            if (route !== "/index.html") {
                reply.header("Vary", "Cookie");
                if (sessionToken(reply.request.headers.cookie)) {
                    head = sessionPreload;
                } else {
                    head = route === "/" ? coverHead : signedOut;
                }
            }
            const homepageHtml = await readFile(homepagePath, "utf8");
            const homepage = homepageHtml.replace(
                "</head>",
                `${head}\n${metadata}\n</head>`,
            );
            return reply
                .type("text/html; charset=utf-8")
                .header("Cache-Control", "no-cache")
                .header("Content-Length", Buffer.byteLength(homepage))
                .send(reply.request.method === "HEAD" ? undefined : homepage);
        };
        for (const path of ["/", "/index.html", ...ACCOUNT_PATHS]) {
            app.route({
                method: ["GET", "HEAD"],
                url: path,
                handler: (_request, reply) => sendHomepage(reply),
            });
        }
        app.get("/.well-known/security.txt", (_request, reply) =>
            sendFile(reply, staticDir, ".well-known/security.txt"),
        );
        app.get("/robots.txt", (_request, reply) =>
            reply
                .type("text/plain; charset=utf-8")
                .header("Cache-Control", "no-cache")
                .send(
                    `User-agent: *\nAllow: /\n${
                        services.publicOrigin
                            ? `Sitemap: ${services.publicOrigin}/sitemap.xml\n`
                            : ""
                    }`,
                ),
        );
        for (const page of ["privacy", "terms"]) {
            app.get(`/${page}`, (_request, reply) =>
                sendFile(reply, staticDir, `legal/${page}.html`),
            );
            app.get(`/${page}/`, (_request, reply) =>
                reply.redirect(`/${page}`, 308),
            );
        }
        if (demoDir) {
            indexablePages.add("/demo/");
            indexablePages.add("/demo/index.html");
            app.get("/demo", (_request, reply) =>
                reply.redirect("/demo/", 308),
            );
            await registerFiles(app, demoDir, "/demo/");
            for (const path of ["/demo/", "/demo/index.html"]) {
                app.get(path, (_request, reply) =>
                    sendFile(reply, demoDir, "index.html"),
                );
            }
        }
        await registerFiles(app, staticDir, "/");
        app.setNotFoundHandler((request, reply) => {
            const pathname = request.url.split("?", 1)[0] ?? "";
            if (request.method === "GET" || request.method === "HEAD") {
                if (demoDir && matchAppRoute(pathname, "", "/demo")) {
                    return sendFile(reply, demoDir, "index.html");
                }
                if (matchAppRoute(pathname, "", "/")) {
                    return sendHomepage(reply);
                }
            }
            return reply
                .code(404)
                .header("Cache-Control", "no-store")
                .send({ error: "This page does not exist." });
        });
    }

    return app;
}
