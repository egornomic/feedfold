import Sqlite from "better-sqlite3";
import {
    DEFAULT_FEED_POLL_INTERVAL_MINUTES,
    normalizeFeedPollInterval,
} from "../shared/feed-options.js";
import type { BootstrapData } from "../shared/types.js";
import { AccountActivity } from "./account-activity.js";
import { WorkerLease } from "./background/lease.js";
import { XMirrors } from "./content/x-mirrors.js";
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
import { initializeDatabase } from "./migrations.js";
import { articleCounts } from "./queries/counts.js";
import { QuotaService } from "./quota.js";
import { ReaderChanges } from "./reader-changes.js";
import { RequestDatabase } from "./request-database.js";
import { RequestLimits } from "./request-limits.js";
import { DESKTOP_POLICY, type ServicePolicy } from "./service-policy.js";

export class AppDatabase {
    readonly worker: WorkerLease;
    readonly connection: Sqlite.Database;
    readonly readers = new ReaderChanges();
    readonly ai: AiRepository;
    readonly articles: ArticleRepository;
    readonly auth: AuthRepository;
    private readonly requests: RequestDatabase;
    readonly requestLimits: RequestLimits;
    readonly activity: AccountActivity;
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
        defaultPollIntervalMinutes = DEFAULT_FEED_POLL_INTERVAL_MINUTES,
        readonly servicePolicy: ServicePolicy = DESKTOP_POLICY,
        readonly xMirrors = XMirrors.configured(),
    ) {
        this.connection = new Sqlite(path);
        const pollIntervalMinutes = normalizeFeedPollInterval(
            defaultPollIntervalMinutes,
        );
        initializeDatabase(this.connection, pollIntervalMinutes, xMirrors);
        this.quotas = new QuotaService(this.connection, servicePolicy);
        this.worker = new WorkerLease(this.connection);

        this.ai = new AiRepository(this.connection, xMirrors);
        this.articles = new ArticleRepository(this.connection);
        this.rules = new RuleRepository(this.connection);
        this.settings = new SettingsRepository(this.connection);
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
            xMirrors,
        );
        const feedRepository = new FeedRepository(
            this.connection,
            this.sources,
            xMirrors,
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
            this.ingestion,
            xMirrors,
        );
        this.requests = new RequestDatabase(this.connection);
        this.requestLimits = new RequestLimits(this.requests);
        this.activity = new AccountActivity(this.requests);
        this.auth = new AuthRepository(
            this.connection,
            this.activity,
            this.quotas,
            pollIntervalMinutes,
            servicePolicy.quotas.registeredAccounts,
        );
        this.opml = new OpmlService(
            this.connection,
            this.feeds,
            this.folders,
            servicePolicy.quotas,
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
        this.activity.close();
        this.worker.close();
        this.requests.close();
        this.connection.close();
    }
}
