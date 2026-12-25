import type { BootstrapData } from "../../../shared/types.js";
import type { ServicePolicy } from "../../service-policy.js";
import type { ArticleRepository } from "../articles/repository.js";
import type { FeedService } from "../feeds/service.js";
import type { FolderService } from "../folders/service.js";
import type { SettingsService } from "../settings/service.js";

export class BootstrapService {
    constructor(
        private readonly articles: ArticleRepository,
        private readonly feeds: FeedService,
        private readonly folders: FolderService,
        private readonly settings: SettingsService,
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
