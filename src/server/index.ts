import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { AuthService } from "./features/auth/service.js";
import { youtubeConfiguration } from "./features/youtube/config.js";
import { YouTubeService } from "./features/youtube/service.js";
import { productionListenMessage, productionLogger } from "./http/logging.js";
import { createApplicationRuntime } from "./runtime/application-runtime.js";
import { RUNTIME_CONFIGURATION } from "./runtime/configuration.js";
import {
    registrationAccountCap,
    registrationMode,
    serverPolicy,
} from "./service-policy.js";

function configuredPublicOrigin(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }
    const origin = new URL(value);
    if (
        !["http:", "https:"].includes(origin.protocol) ||
        origin.username ||
        origin.password ||
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash
    ) {
        throw new Error(
            "FEEDFOLD_PUBLIC_ORIGIN must be an http(s) origin without a path",
        );
    }
    if (
        origin.protocol !== "https:" &&
        origin.hostname !== "localhost" &&
        origin.hostname !== "127.0.0.1" &&
        origin.hostname !== "[::1]"
    ) {
        throw new Error(
            "FEEDFOLD_PUBLIC_ORIGIN must use HTTPS unless it is localhost",
        );
    }
    return origin.origin;
}

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port <= 0) {
    throw new Error("PORT must be a positive integer");
}
const configuredDatabasePath = process.env.DATABASE_PATH;
const databasePath = resolve(configuredDatabasePath ?? "./data/feedfold.db");
const staticDir = fileURLToPath(new URL("../client", import.meta.url));
const demoDir = fileURLToPath(new URL("../demo", import.meta.url));
const publicOrigin = configuredPublicOrigin(process.env.FEEDFOLD_PUBLIC_ORIGIN);

const runtime = createApplicationRuntime({
    servicePolicy: serverPolicy({
        registeredAccounts: registrationAccountCap(
            process.env.FEEDFOLD_MAX_ACCOUNTS,
        ),
    }),
    databasePath,
    credentialCipher: null,
});
const { database } = runtime;
const authService = new AuthService(
    database.auth,
    RUNTIME_CONFIGURATION.pollIntervalMinutes,
    {
        registrationMode: registrationMode(
            process.env.FEEDFOLD_REGISTRATION_MODE,
        ),
    },
);
const youtubeConfig = youtubeConfiguration(process.env, publicOrigin);
const youtubeService = youtubeConfig
    ? new YouTubeService(database, database.readers, youtubeConfig)
    : undefined;
const app = await createApp({
    ...(youtubeService ? { youtubeService } : {}),
    ...runtime,
    authService,
    staticDir,
    demoDir,
    logger: process.env.NODE_ENV === "production" ? productionLogger() : false,
    ...(publicOrigin === undefined ? {} : { publicOrigin }),
});

// A stop signal can arrive while the host name is still being resolved.
// Finish opening the listener before closing its connections and services.
const shutdown = Promise.withResolvers<NodeJS.Signals>();
process.once("SIGINT", shutdown.resolve);
process.once("SIGTERM", shutdown.resolve);

try {
    runtime.start();
    await app.listen({
        host,
        port,
        listenTextResolver: productionListenMessage,
    });
    const signal = await shutdown.promise;
    app.log.info({ signal }, "Stopping feedfold");
} catch {
    app.log.error({ event: "startup_failed" }, "feedfold failed to start");
    process.exitCode = 1;
}

try {
    await app.close();
} catch {
    app.log.error(
        { event: "shutdown_failed" },
        "feedfold did not shut down cleanly",
    );
    process.exitCode = 1;
}
