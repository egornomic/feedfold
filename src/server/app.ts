import rateLimit from "@fastify/rate-limit";
import Fastify, {
    type FastifyInstance,
    type FastifyRequest,
    type FastifyServerOptions,
    LogController,
} from "fastify";
import { accountActions } from "./account-actions.js";
import type { AuthService } from "./features/auth/service.js";
import type { YouTubeService } from "./features/youtube/service.js";
import { registerAccess } from "./http/access.js";
import { aiRoutes } from "./http/ai-routes.js";
import { authRoutes } from "./http/auth-routes.js";
import { compressResponse } from "./http/compression.js";
import { libraryRoutes } from "./http/library-routes.js";
import { registerOperationalLogging } from "./http/logging.js";
import { mediaRoutes } from "./http/media-routes.js";
import { registerReaderEvents } from "./http/reader-events.js";
import { registerRequestErrors } from "./http/request-errors.js";
import { registerResponsePolicy } from "./http/response-policy.js";
import { registerSite, type SiteOptions } from "./http/site.js";
import { youtubeRoutes } from "./http/youtube-routes.js";
import type { ApplicationServices } from "./runtime/application-runtime.js";

interface AppServices extends ApplicationServices, SiteOptions {
    authService: AuthService;
    youtubeService?: YouTubeService;
    logger?: FastifyServerOptions["logger"];
}

/** The HTTP host takes ownership of the supplied application services. */
export async function createApp(
    services: AppServices,
): Promise<FastifyInstance> {
    const app = Fastify({
        logger: services.logger ?? false,
        logController: new LogController({ disableRequestLogging: true }),
        bodyLimit: 10 * 1024 * 1024,
        trustProxy: ["loopback", "linklocal", "uniquelocal"],
    });
    app.addHook("onClose", services.close);
    app.addHook("onResponse", async () => {
        // Node closes idle connections when shutdown starts. Active requests
        // become idle only after we send their responses.
        if (!app.server.listening) {
            app.server.closeIdleConnections();
        }
    });
    registerOperationalLogging(app);
    registerRequestErrors(app);
    app.addHook("onSend", compressResponse);
    registerResponsePolicy(app, services.publicOrigin);
    // The access hook runs the limiter before looking up a session.
    await app.register(rateLimit, { global: false });
    const { aiService: ai, mediaService } = services;
    const session = registerAccess(
        app,
        services.authService,
        services.database.readers,
        services.publicOrigin,
    );
    const userId = (request: FastifyRequest) => session(request).user.id;

    const { notifyReaders, closeExpiredSessions } = registerReaderEvents(app, {
        readers: services.database.readers,
        sessions: services.authService.sessions,
        session,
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
        closeExpiredSessions,
        actions: accountActions(services, () => {
            app.log.warn(
                { event: "youtube_revocation_failed" },
                "The local account was deleted. Google access could not be revoked.",
            );
        }),
        readerVersion: (id: number) => services.database.readers.version(id),
        authService: services.authService,
        ...(services.publicOrigin === undefined
            ? {}
            : { configuredOrigin: services.publicOrigin }),
    });
    await app.register(libraryRoutes, { services, userId, notifyReaders });
    await app.register(mediaRoutes, {
        mediaService,
        userId,
    });
    await app.register(aiRoutes, { ai, userId, notifyReaders });
    // biome-ignore-end lint/nursery/noMisusedPromises: End of async plugin registrations.

    await registerSite(app, services);
    return app;
}
