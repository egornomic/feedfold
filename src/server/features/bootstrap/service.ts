import type { BootstrapData } from "../../../shared/types.js";
import type { ServicePolicy } from "../../service-policy.js";
import type { ArticleRepository } from "../articles/repository.js";
import type { FeedService } from "../feeds/service.js";
import type { FolderRepository } from "../folders/repository.js";
import type { SettingsRepository } from "../settings/repository.js";

export class BootstrapService {
    constructor(
        private readonly articles: ArticleRepository,
        private readonly feeds: FeedService,
        private readonly folders: FolderRepository,
        private readonly settings: SettingsRepository,
        private readonly servicePolicy: ServicePolicy,
    ) {}

    getBootstrap(userId: number): Omit<BootstrapData, "aiSettings"> {
        const { counts, feeds, folders } = this.articles.getCounts(userId);
        return {
            folders: this.folders.listFolders(userId, folders),
            feeds: this.feeds.listFeeds(userId, feeds),
            settings: this.settings.getSettings(userId),
            counts,
            capabilities: { manualRefresh: this.servicePolicy.manualRefresh },
        };
    }
}
