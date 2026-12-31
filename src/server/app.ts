import Fastify, {
    type FastifyInstance,
    type FastifyRequest,
    type FastifyServerOptions,
    LogController,
} from "fastify";
import type { ApiInput } from "../shared/api/operations.js";
import {
    readerMutationRoutes,
    sharedReaderStateRoutes,
} from "../shared/reader-mutations.js";
import { applicationError } from "./application-error.js";
import {
    ApplicationService,
    type ApplicationServices,
} from "./application-service.js";
import { aiRoutes } from "./features/ai/routes.js";
import { articleRoutes } from "./features/articles/routes.js";
import { authRoutes } from "./features/auth/routes.js";
import type { AuthService } from "./features/auth/service.js";
import { bootstrapRoutes } from "./features/bootstrap/routes.js";
import { feedRoutes } from "./features/feeds/routes.js";
import { folderRoutes } from "./features/folders/routes.js";
import { opmlRoutes } from "./features/opml/routes.js";
import { refreshRoutes } from "./features/refresh/routes.js";
import { ruleRoutes } from "./features/rules/routes.js";
import { settingsRoutes } from "./features/settings/routes.js";
import { youtubeRoutes } from "./features/youtube/routes.js";
import type { YouTubeService } from "./features/youtube/service.js";
import { registerAccess } from "./http/access.js";
import { compressResponse } from "./http/compression.js";
import { registerOperationalLogging } from "./http/logging.js";
import { registerResponsePolicy } from "./http/response-policy.js";
import { registerSite, type SiteOptions } from "./http/site.js";

interface AppServices extends ApplicationServices, SiteOptions {
    authService: AuthService;
    youtubeService?: YouTubeService;
    logger?: FastifyServerOptions["logger"];
}

export async function createApp(
    services: AppServices,
): Promise<FastifyInstance> {
    const app = Fastify({
        logger: services.logger ?? false,
        logController: new LogController({ disableRequestLogging: true }),
        bodyLimit: 10 * 1024 * 1024,
        trustProxy: ["loopback", "linklocal", "uniquelocal"],
    });
    registerOperationalLogging(app);
    app.addHook("onSend", compressResponse);
    registerResponsePolicy(app, services.publicOrigin);
    const { aiService: ai, xMediaService: xMedia } = services;
    const application = new ApplicationService(services);
    const session = registerAccess(
        app,
        services.authService,
        services.database.readers,
        services.publicOrigin,
    );
    const userId = (request: FastifyRequest) => session(request).user.id;

    const notifyReaders = (
        request: FastifyRequest,
        change?: ApiInput<"updateArticleState">,
    ) => {
        const reader = request.headers["x-feedfold-reader"];
        services.database.readers.publish(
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
        if (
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

    // biome-ignore-start lint/nursery/noMisusedPromises: Fastify awaits async plugins.
    await app.register(youtubeRoutes, {
        youtube: services.youtubeService,
        session,
        publicOrigin: services.publicOrigin,
    });
    if (services.youtubeService) {
        const youtube = services.youtubeService;
        app.addHook("onReady", async () => youtube.start());
        app.addHook("onClose", async () => youtube.stop());
    }
    await app.register(authRoutes, {
        session,
        beforeLogout: (id: number, deviceId: string) =>
            ai.deleteDeviceKeys(id, deviceId),
        readerVersion: (id: number) => services.database.readers.version(id),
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
        readers: services.database.readers,
        authService: services.authService,
        session,
    });
    await app.register(opmlRoutes, {
        opml: services.database.opml,
        application,
        userId,
    });

    // biome-ignore-end lint/nursery/noMisusedPromises: End of async plugin registrations.

    await registerSite(app, services);
    return app;
}
