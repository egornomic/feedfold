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

const maxAccounts = registrationAccountCap(process.env.FEEDFOLD_MAX_ACCOUNTS);
const runtime = createApplicationRuntime({
    servicePolicy: serverPolicy({ registeredAccounts: maxAccounts || null }),
    databasePath,
    credentialCipher: null,
});
const { database } = runtime.services;
const authService = new AuthService(
    database.auth,
    RUNTIME_CONFIGURATION.pollIntervalMinutes,
    {
        maxAccounts,
        registrationMode: registrationMode(
            process.env.FEEDFOLD_REGISTRATION_MODE,
        ),
    },
);
const youtubeConfig = youtubeConfiguration(process.env, publicOrigin);
const youtubeService = youtubeConfig
    ? new YouTubeService(
          database,
          runtime.services.refreshService,
          youtubeConfig,
      )
    : undefined;
const app = await createApp({
    ...(youtubeService ? { youtubeService } : {}),
    ...runtime.services,
    authService,
    staticDir,
    demoDir,
    logger: process.env.NODE_ENV === "production" ? productionLogger() : false,
    ...(publicOrigin === undefined ? {} : { publicOrigin }),
});

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
    if (shuttingDown) {
        return;
    }
    shuttingDown = true;
    app.log.info({ signal }, "Stopping feedfold");
    try {
        await app.close();
        await runtime.close();
    } catch {
        app.log.error(
            { event: "shutdown_failed" },
            "feedfold did not shut down cleanly",
        );
        process.exitCode = 1;
    }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
    runtime.start();
    await app.listen({
        host,
        port,
        listenTextResolver: productionListenMessage,
    });
} catch {
    app.log.error({ event: "startup_failed" }, "feedfold failed to start");
    await runtime.close();
    process.exitCode = 1;
}
