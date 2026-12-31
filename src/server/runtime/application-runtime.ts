import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { AppDatabase, WORKER_LEASE_MS } from "../database.js";
import type { CredentialCipherLike } from "../features/ai/credential-cipher.js";
import { AiService } from "../features/ai/service.js";
import { ExtractionQueue } from "../features/extraction/queue.js";
import { DefaultFeedSourceLoader } from "../features/feeds/source-loader.js";
import { TelegramMediaService } from "../features/feeds/telegram/media.js";
import {
    WebFeedService,
    type WebFeedServiceOptions,
} from "../features/feeds/web/service.js";
import { XMediaService } from "../features/feeds/x/media.js";
import { FeedRefreshService } from "../features/refresh/service.js";
import { closePublicNetwork } from "../network/public.js";
import {
    DEFAULT_SERVER_POLICY,
    type ServicePolicy,
} from "../service-policy.js";
import { RUNTIME_CONFIGURATION } from "./configuration.js";

export interface ApplicationServices {
    database: AppDatabase;
    extractionQueue: ExtractionQueue;
    refreshService: FeedRefreshService;
    webFeedService?: WebFeedService;
    aiService: AiService;
    telegramMediaService: TelegramMediaService;
    xMediaService: XMediaService;
    feedDiscoveryTimeoutMs?: number;
}

export interface ApplicationServicesOptions {
    database: AppDatabase;
    credentialCipher: CredentialCipherLike | null;
    configuration?: typeof RUNTIME_CONFIGURATION;
    webFeed?: Omit<WebFeedServiceOptions, "quotas" | "timeoutMs">;
    extractionQueue?: ExtractionQueue;
    refreshService?: FeedRefreshService;
    webFeedService?: WebFeedService;
    aiService?: AiService;
    telegramMediaService?: TelegramMediaService;
    xMediaService?: XMediaService;
    feedDiscoveryTimeoutMs?: number;
}

/** Builds services for an existing database; the caller owns their lifetime. */
export function createApplicationServices({
    database,
    credentialCipher,
    configuration = RUNTIME_CONFIGURATION,
    extractionQueue = new ExtractionQueue(
        database.extractions,
        2,
        configuration.articleFetchTimeoutMs,
    ),
    webFeed,
    webFeedService = new WebFeedService({
        ...webFeed,
        timeoutMs: configuration.webFeedLoadTimeoutMs,
        quotas: database.quotas,
    }),
    refreshService = new FeedRefreshService(
        database,
        new DefaultFeedSourceLoader(
            (task) => database.quotas.runOutbound(task),
            configuration.feedFetchTimeoutMs,
            webFeedService,
        ),
        3,
    ),
    aiService = new AiService(database, {
        credentialCipher,
    }),
    feedDiscoveryTimeoutMs = configuration.feedFetchTimeoutMs,
    telegramMediaService = new TelegramMediaService(
        feedDiscoveryTimeoutMs,
        undefined,
        database.quotas,
    ),
    xMediaService = new XMediaService(
        feedDiscoveryTimeoutMs,
        undefined,
        database.quotas,
    ),
}: ApplicationServicesOptions) {
    return {
        database,
        extractionQueue,
        webFeedService,
        refreshService,
        aiService,
        telegramMediaService,
        xMediaService,
        feedDiscoveryTimeoutMs,
    };
}

export interface ApplicationRuntimeOptions {
    databasePath: string;
    configuration?: typeof RUNTIME_CONFIGURATION;
    credentialCipher: CredentialCipherLike | null;
    servicePolicy?: ServicePolicy;
    webFeed?: Omit<WebFeedServiceOptions, "quotas" | "timeoutMs">;
}

/** Owns the application services and their process lifetime in either host. */
export function createApplicationRuntime({
    databasePath,
    configuration = RUNTIME_CONFIGURATION,
    credentialCipher,
    servicePolicy = DEFAULT_SERVER_POLICY,
    webFeed,
}: ApplicationRuntimeOptions) {
    mkdirSync(dirname(databasePath), { recursive: true });
    const database = new AppDatabase(
        databasePath,
        configuration.pollIntervalMinutes,
        servicePolicy,
    );
    const services = createApplicationServices({
        database,
        configuration,
        credentialCipher,
        ...(webFeed === undefined ? {} : { webFeed }),
    });
    const { extractionQueue, refreshService, webFeedService } = services;
    let retentionTimer: ReturnType<typeof setInterval> | undefined;
    let workerTimer: ReturnType<typeof setInterval> | undefined;

    return {
        services,
        start(): void {
            database.auth.pruneInvitationHistory();
            retentionTimer = setInterval(
                () => {
                    database.auth.pruneInvitationHistory();
                    database.articles.snapshots.prune();
                },
                60 * 60 * 1_000,
            );
            retentionTimer.unref();
            workerTimer = setInterval(() => {
                if (database.recoverInterruptedWork()) {
                    extractionQueue.start();
                }
            }, WORKER_LEASE_MS / 2);
            workerTimer.unref();
            extractionQueue.start();
            refreshService.start();
        },
        async close(): Promise<void> {
            clearInterval(retentionTimer);
            clearInterval(workerTimer);
            await Promise.all([refreshService.stop(), extractionQueue.stop()]);
            await webFeedService.close();
            await closePublicNetwork();
            database.close();
        },
    };
}
