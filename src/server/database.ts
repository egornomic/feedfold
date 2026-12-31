import Sqlite from "better-sqlite3";
import {
    DEFAULT_ARTICLE_ORDERING,
    normalizeFeedPollInterval,
} from "../shared/types.js";
import { AiRepository } from "./features/ai/repository.js";
import { ArticleRepository } from "./features/articles/repository.js";
import { AuthRepository } from "./features/auth/repository.js";
import { BootstrapService } from "./features/bootstrap/service.js";
import { ExtractionRepository } from "./features/extraction/repository.js";
import { ExtractionService } from "./features/extraction/service.js";
import { FeedIngestionService } from "./features/feeds/ingestion-service.js";
import { FeedRepository } from "./features/feeds/repository.js";
import { WEB_FEED_POLL_INTERVAL_MINUTES } from "./features/feeds/schedule.js";
import { FeedService } from "./features/feeds/service.js";
import { FeedSourceRepository } from "./features/feeds/source-repository.js";
import { FolderRepository } from "./features/folders/repository.js";
import { FolderService } from "./features/folders/service.js";
import { OpmlService } from "./features/opml/service.js";
import { RuleRepository } from "./features/rules/repository.js";
import { SettingsRepository } from "./features/settings/repository.js";
import { SettingsService } from "./features/settings/service.js";
import { migrateDatabase } from "./migrations.js";
import { QuotaService } from "./quota.js";
import { ReaderChanges } from "./reader-changes.js";
import { DESKTOP_POLICY, type ServicePolicy } from "./service-policy.js";

export const WORKER_LEASE_MS = 120_000;

export class AppDatabase {
    private readonly workerId: number;
    readonly connection: Sqlite.Database;
    readonly readers = new ReaderChanges();
    readonly wasNewDatabase: boolean;
    readonly ai: AiRepository;
    readonly articles: ArticleRepository;
    readonly auth: AuthRepository;
    readonly bootstrap: BootstrapService;
    readonly extractions: ExtractionService;
    readonly feeds: FeedService;
    readonly sources: FeedSourceRepository;
    readonly ingestion: FeedIngestionService;
    readonly folders: FolderService;
    readonly opml: OpmlService;
    readonly rules: RuleRepository;
    readonly settings: SettingsService;
    readonly servicePolicy: ServicePolicy;
    readonly quotas: QuotaService;

    constructor(
        path: string,
        defaultPollIntervalMinutes = 30,
        servicePolicy = DESKTOP_POLICY,
    ) {
        this.servicePolicy = servicePolicy;
        this.connection = new Sqlite(path);
        this.connection.pragma("busy_timeout = 5000");
        this.connection.pragma("foreign_keys = ON");
        try {
            this.connection.pragma("journal_mode = WAL");
        } catch (error) {
            if (
                !(error instanceof Sqlite.SqliteError) ||
                error.code !== "SQLITE_BUSY"
            ) {
                throw error;
            }
            // Concurrent openers can both hold read locks on a new file.
            // Wait for the writer with the configured timeout before retrying.
            this.connection.exec("BEGIN IMMEDIATE; COMMIT");
            this.connection.pragma("journal_mode = WAL");
        }
        this.wasNewDatabase =
            this.connection
                .prepare(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
                )
                .get() === undefined;
        migrateDatabase(this.connection, WEB_FEED_POLL_INTERVAL_MINUTES);
        this.quotas = new QuotaService(this.connection, servicePolicy);
        if (this.wasNewDatabase) {
            this.connection
                .prepare(
                    "UPDATE settings SET ordering = ?, poll_interval_minutes = ? WHERE user_id = 1",
                )
                .run(
                    DEFAULT_ARTICLE_ORDERING,
                    normalizeFeedPollInterval(defaultPollIntervalMinutes),
                );
        }
        this.workerId = this.renewWorker(null).id;

        this.ai = new AiRepository(this.connection);
        this.articles = new ArticleRepository(this.connection);
        this.rules = new RuleRepository(this.connection);
        const settingsRepository = new SettingsRepository(this.connection);
        this.settings = new SettingsService(
            this.connection,
            settingsRepository,
            this.ai,
        );

        const folderRepository = new FolderRepository(this.connection);
        this.sources = new FeedSourceRepository(
            this.connection,
            servicePolicy.accountActivityWindowDays,
            this.workerId,
        );
        this.ingestion = new FeedIngestionService(
            this.connection,
            this.sources,
            this.rules,
            this.quotas,
        );
        const feedRepository = new FeedRepository(
            this.connection,
            folderRepository,
            this.sources,
        );
        const extractionRepository = new ExtractionRepository(
            this.connection,
            this.workerId,
        );
        this.folders = new FolderService(
            this.connection,
            folderRepository,
            this.rules,
        );
        this.feeds = new FeedService(
            this.connection,
            feedRepository,
            folderRepository,
            this.rules,
            servicePolicy,
            this.sources,
            this.ingestion,
        );
        this.auth = new AuthRepository(this.connection, this.quotas);
        this.extractions = new ExtractionService(
            this.connection,
            extractionRepository,
            this.rules,
            this.quotas,
        );
        this.bootstrap = new BootstrapService(
            this.articles,
            this.feeds,
            this.folders,
            this.settings,
            servicePolicy,
        );
        this.opml = new OpmlService(this.feeds, this.folders, this.quotas);
    }

    // Opening another connection must not cancel an active download. Only
    // recover jobs whose worker closed or stopped renewing its lease.
    recoverInterruptedWork(): boolean {
        return this.renewWorker(this.workerId).requeued;
    }

    private renewWorker(id: number | null) {
        return this.connection.transaction(() => {
            const now = Date.now();
            // A null ID asks SQLite for a new worker on the first call.
            const worker = this.connection
                .prepare(
                    "INSERT OR REPLACE INTO background_workers(id, expires_at) VALUES (?, ?)",
                )
                .run(id, now + WORKER_LEASE_MS);
            this.connection
                .prepare("DELETE FROM background_workers WHERE expires_at <= ?")
                .run(now);
            this.connection.exec(`
                UPDATE feed_sources SET refresh_id = NULL, refresh_worker = NULL WHERE refresh_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM background_workers WHERE id = refresh_worker)
            `);
            const pending = this.connection
                .prepare(
                    `UPDATE articles SET extraction_status = 'pending', extraction_worker = NULL
                     WHERE extraction_status = 'processing'
                       AND NOT EXISTS (SELECT 1 FROM background_workers WHERE id = extraction_worker)`,
                )
                .run();
            return {
                id: Number(worker.lastInsertRowid),
                requeued: pending.changes > 0,
            };
        })();
    }

    close(): void {
        this.connection
            .prepare("DELETE FROM background_workers WHERE id = ?")
            .run(this.workerId);
        this.connection.close();
    }
}
