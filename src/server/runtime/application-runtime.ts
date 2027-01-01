import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { AppDatabase, WORKER_LEASE_MS } from "../database.js";
import type { CredentialCipherLike } from "../features/ai/credential-cipher.js";
import { AiService } from "../features/ai/service.js";
import { ExtractionQueue } from "../features/extraction/queue.js";
import { FeedSourceLoader } from "../features/feeds/source-loader.js";
import { TelegramMediaService } from "../features/feeds/telegram/media.js";
import {
    WebFeedService,
    type WebFeedServiceOptions,
} from "../features/feeds/web/service.js";
import { XMediaService } from "../features/feeds/x/media.js";
import { FeedRefreshService } from "../features/refresh/service.js";
import { closePublicNetwork, fetchPublic } from "../network/public.js";
import { PublisherClient } from "../network/publisher.js";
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
    feedDiscovery: { timeoutMs: number; fetcher: typeof fetchPublic };
}

export interface ApplicationServicesOptions {
    database: AppDatabase;
    credentialCipher: CredentialCipherLike | null;
    configuration?: typeof RUNTIME_CONFIGURATION;
    webFeed?: Omit<WebFeedServiceOptions, "quotas" | "timeoutMs">;
    aiService?: AiService;
    feedFetcher?: typeof fetchPublic;
}

/** Builds services for an existing database; the caller owns their lifetime. */
export function createApplicationServices({
    database,
    credentialCipher,
    configuration = RUNTIME_CONFIGURATION,
    webFeed,
    feedFetcher = fetchPublic,
    aiService = new AiService(database, { credentialCipher }),
}: ApplicationServicesOptions) {
    const publisher = new PublisherClient(feedFetcher, database.quotas);
    const webFeedService = new WebFeedService({
        ...webFeed,
        timeoutMs: configuration.webFeedLoadTimeoutMs,
        quotas: database.quotas,
    });
    const extractionQueue = new ExtractionQueue(
        database.extractions,
        publisher,
        database.servicePolicy.quotas.articleExtractionsConcurrent ?? 2,
        configuration.articleFetchTimeoutMs,
    );
    const refreshService = new FeedRefreshService(
        database,
        new FeedSourceLoader(
            database.quotas,
            configuration.feedFetchTimeoutMs,
            webFeedService,
            feedFetcher,
        ),
    );
    return {
        database,
        extractionQueue,
        webFeedService,
        refreshService,
        aiService,
        telegramMediaService: new TelegramMediaService(
            publisher,
            configuration.feedFetchTimeoutMs,
        ),
        xMediaService: new XMediaService(
            publisher,
            configuration.feedFetchTimeoutMs,
        ),
        feedDiscovery: {
            timeoutMs: configuration.feedFetchTimeoutMs,
            fetcher: feedFetcher,
        },
        async stop() {
            await Promise.all([refreshService.stop(), extractionQueue.stop()]);
            await webFeedService.close();
        },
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
    const { extractionQueue, refreshService } = services;
    let retentionTimer: ReturnType<typeof setInterval> | undefined;
    let workerTimer: ReturnType<typeof setInterval> | undefined;

    return {
        services,
        start(): void {
            database.auth.invitations.pruneHistory();
            retentionTimer = setInterval(
                () => {
                    database.auth.invitations.pruneHistory();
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
            await services.stop();
            await closePublicNetwork();
            database.close();
        },
    };
}
