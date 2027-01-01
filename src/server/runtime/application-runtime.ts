import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { AppDatabase } from "../database.js";
import type { CredentialCipherLike } from "../features/ai/credential-cipher.js";
import { AiService } from "../features/ai/service.js";
import { ArticleMediaService } from "../features/articles/media.js";
import { ExtractionQueue } from "../features/extraction/queue.js";
import { FeedRefreshService } from "../features/feeds/refresh.js";
import { FeedSubscriptionService } from "../features/feeds/subscription-service.js";
import { TelegramMediaService } from "../features/feeds/telegram/media.js";
import {
    WebFeedService,
    type WebFeedServiceOptions,
} from "../features/feeds/web/service.js";
import { XMediaService } from "../features/feeds/x/media.js";
import { XThreads } from "../features/feeds/x/thread.js";
import { PinnedPublicProxy } from "../network/proxy.js";
import { PublisherClient, type PublisherFetch } from "../network/publisher.js";
import {
    DEFAULT_SERVER_POLICY,
    type ServicePolicy,
} from "../service-policy.js";
import { RUNTIME_CONFIGURATION } from "./configuration.js";

export type ApplicationServices = ReturnType<typeof createApplicationServices>;

interface ApplicationServicesOptions {
    database: AppDatabase;
    credentialCipher: CredentialCipherLike | null;
    configuration?: typeof RUNTIME_CONFIGURATION;
    webFeed?: Omit<WebFeedServiceOptions, "quotas" | "timeoutMs">;
    aiService?: AiService;
    feedFetcher?: PublisherFetch;
}

/** Closes the services and leaves the supplied database with its owner. */
export function createApplicationServices({
    database,
    credentialCipher,
    configuration = RUNTIME_CONFIGURATION,
    webFeed,
    feedFetcher,
    aiService = new AiService(database, { credentialCipher }),
}: ApplicationServicesOptions) {
    const proxy = new PinnedPublicProxy();
    const publisher = new PublisherClient(
        feedFetcher ?? proxy.fetch,
        database.quotas,
    );
    const webFeedService = new WebFeedService({
        ...webFeed,
        timeoutMs: configuration.webFeedLoadTimeoutMs,
        quotas: database.quotas,
    });
    const extractionQueue = new ExtractionQueue(
        database.extractions,
        database.quotas,
        publisher,
        configuration.articleFetchTimeoutMs,
        database.xMirrors,
    );
    const feedClients = {
        publisher,
        web: webFeedService,
        xThreads: new XThreads(),
        timeoutMs: configuration.feedFetchTimeoutMs,
    };
    const refreshService = new FeedRefreshService(database, feedClients);
    return {
        database,
        extractionQueue,
        webFeedService,
        refreshService,
        aiService,
        mediaService: new ArticleMediaService(
            database.articles,
            database.quotas,
            new TelegramMediaService(
                publisher,
                configuration.feedFetchTimeoutMs,
            ),
            new XMediaService(
                publisher,
                configuration.feedFetchTimeoutMs,
                database.xMirrors,
            ),
        ),
        subscriptions: new FeedSubscriptionService(
            database.feeds,
            refreshService,
            database.quotas,
            feedClients,
        ),
        async close() {
            await Promise.all([refreshService.stop(), extractionQueue.stop()]);
            await Promise.all([webFeedService.close(), proxy.close()]);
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

    return {
        ...services,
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
            database.worker.start(() => extractionQueue.start());
            extractionQueue.start();
            refreshService.start();
        },
        async close(): Promise<void> {
            clearInterval(retentionTimer);
            await services.close();
            database.close();
        },
    };
}
