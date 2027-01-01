import Sqlite from "better-sqlite3";
import {
    DEFAULT_ARTICLE_ORDERING,
    normalizeFeedPollInterval,
} from "../shared/reading-options.js";
import type { BootstrapData } from "../shared/types.js";
import { WorkerLease } from "./background/lease.js";
import { AiRepository } from "./features/ai/repository.js";
import { ArticleRepository } from "./features/articles/repository.js";
import { AuthRepository } from "./features/auth/repository.js";
import { ExtractionRepository } from "./features/extraction/repository.js";
import { FeedIngestionService } from "./features/feeds/ingestion-service.js";
import { FeedRepository } from "./features/feeds/repository.js";
import { FeedService } from "./features/feeds/service.js";
import { FeedSourceRepository } from "./features/feeds/source-repository.js";
import { FolderRepository } from "./features/folders/repository.js";
import { OpmlService } from "./features/opml/service.js";
import { RuleRepository } from "./features/rules/repository.js";
import { SettingsRepository } from "./features/settings/repository.js";
import { migrateDatabase } from "./migrations.js";
import { articleCounts } from "./queries/counts.js";
import { QuotaService } from "./quota.js";
import { ReaderChanges } from "./reader-changes.js";
import { RequestLimits } from "./request-limits.js";
import { DESKTOP_POLICY, type ServicePolicy } from "./service-policy.js";

function openDatabase(path: string, defaultPollIntervalMinutes: number) {
    const connection = new Sqlite(path);
    connection.pragma("busy_timeout = 5000");
    connection.pragma("foreign_keys = ON");
    try {
        connection.pragma("journal_mode = WAL");
    } catch (error) {
        if (
            !(error instanceof Sqlite.SqliteError) ||
            error.code !== "SQLITE_BUSY"
        ) {
            throw error;
        }
        // Concurrent openers can both hold read locks on a new file.
        // Wait for the writer with the configured timeout before retrying.
        connection.exec("BEGIN IMMEDIATE; COMMIT");
        connection.pragma("journal_mode = WAL");
    }
    const wasNewDatabase =
        connection
            .prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            )
            .get() === undefined;
    migrateDatabase(connection);
    if (wasNewDatabase) {
        connection
            .prepare(
                "UPDATE settings SET ordering = ?, poll_interval_minutes = ? WHERE user_id = 1",
            )
            .run(
                DEFAULT_ARTICLE_ORDERING,
                normalizeFeedPollInterval(defaultPollIntervalMinutes),
            );
    }
    return connection;
}

export class AppDatabase {
    readonly worker: WorkerLease;
    readonly connection: Sqlite.Database;
    readonly readers = new ReaderChanges();
    readonly ai: AiRepository;
    readonly articles: ArticleRepository;
    readonly auth: AuthRepository;
    readonly requestLimits: RequestLimits;
    readonly extractions: ExtractionRepository;
    readonly feeds: FeedService;
    readonly sources: FeedSourceRepository;
    readonly ingestion: FeedIngestionService;
    readonly folders: FolderRepository;
    readonly opml: OpmlService;
    readonly rules: RuleRepository;
    readonly settings: SettingsRepository;
    readonly quotas: QuotaService;

    constructor(
        path: string,
        defaultPollIntervalMinutes = 30,
        readonly servicePolicy: ServicePolicy = DESKTOP_POLICY,
    ) {
        this.connection = openDatabase(path, defaultPollIntervalMinutes);
        this.quotas = new QuotaService(this.connection, servicePolicy);
        this.worker = new WorkerLease(this.connection);

        this.ai = new AiRepository(this.connection);
        this.articles = new ArticleRepository(this.connection);
        this.rules = new RuleRepository(this.connection);
        this.settings = new SettingsRepository(this.connection, this.ai);
        this.folders = new FolderRepository(
            this.connection,
            this.rules.matches,
        );
        this.sources = new FeedSourceRepository(
            this.connection,
            servicePolicy.accountActivityWindowDays,
            this.worker.id,
        );
        this.ingestion = new FeedIngestionService(
            this.connection,
            this.sources,
            this.rules.matches,
            this.quotas,
        );
        const feedRepository = new FeedRepository(
            this.connection,
            this.sources,
        );
        this.extractions = new ExtractionRepository(
            this.connection,
            this.worker.id,
            this.rules.matches,
            this.quotas,
        );
        this.feeds = new FeedService(
            this.connection,
            feedRepository,
            this.folders,
            servicePolicy,
            this.sources,
            this.ingestion,
        );
        this.requestLimits = new RequestLimits(this.connection);
        this.auth = new AuthRepository(
            this.connection,
            this.quotas,
            this.requestLimits,
        );
        this.opml = new OpmlService(
            this.connection,
            this.feeds,
            this.folders,
            this.quotas,
        );
    }

    getBootstrap(userId: number): Omit<BootstrapData, "aiSettings"> {
        // A refresh in another process must not change subscriptions between
        // reading their counts and loading the matching rows.
        return this.connection.transaction(() => {
            const { counts, feeds, folders } = articleCounts(
                this.connection,
                userId,
            );
            return {
                folders: this.folders.listFolders(userId, folders),
                feeds: this.feeds.listFeeds(userId, feeds),
                settings: this.settings.getSettings(userId),
                counts,
                capabilities: {
                    manualRefresh: this.servicePolicy.manualRefresh,
                },
            };
        })();
    }

    close(): void {
        this.worker.close();
        this.connection.close();
    }
}
