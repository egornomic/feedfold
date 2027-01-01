import { telegramPostIdentity } from "../../../shared/telegram.js";
import { xVideoPostIds } from "../../../shared/x.js";
import { ApplicationApiError, requireResource } from "../../errors.js";
import { QuotaExceededError, type QuotaService } from "../../quota.js";
import type { TelegramMediaService } from "../feeds/telegram/media.js";
import type { XMediaService } from "../feeds/x/media.js";
import type { ArticleRepository } from "./repository.js";

async function loadMedia<T>(resource: string, load: () => Promise<T>) {
    try {
        return await load();
    } catch (error) {
        if (error instanceof QuotaExceededError) {
            throw error;
        }
        throw new ApplicationApiError(
            502,
            `${resource} is temporarily unavailable. Try again.`,
        );
    }
}

export class ArticleMediaService {
    constructor(
        private readonly articles: ArticleRepository,
        private readonly quotas: QuotaService,
        private readonly telegram: TelegramMediaService,
        private readonly x: XMediaService,
    ) {}

    async telegramItems(userId: number, articleId: number) {
        const url = this.articles.getMediaSource(userId, articleId)?.url;
        if (!url || !telegramPostIdentity(url)) {
            throw new ApplicationApiError(404, "Telegram media was not found.");
        }
        this.quotas.consume("media_proxy", userId);
        return loadMedia("Telegram media", () =>
            this.telegram.mediaForPost(url),
        );
    }

    async telegramPreviewUrl(
        userId: number,
        articleId: number,
    ): Promise<string> {
        const first = (await this.telegramItems(userId, articleId))[0];
        return requireResource(
            first?.posterUrl ?? first?.sourceUrl,
            "Telegram media",
        );
    }

    async xMedia(userId: number, articleId: number, postId: string) {
        const article = this.articles.getMediaSource(userId, articleId);
        if (
            !xVideoPostIds(article?.url, article?.feedContentHtml).includes(
                postId,
            )
        ) {
            throw new ApplicationApiError(404, "X video was not found.");
        }
        this.quotas.consume("media_proxy", userId);
        return loadMedia("X video", () => this.x.mediaForPost(postId));
    }

    async xVideo(
        userId: number,
        articleId: number,
        postId: string,
        range?: string,
    ) {
        const media = await this.xMedia(userId, articleId, postId);
        return loadMedia("X video", () =>
            this.x.videoResponse(media.sourceUrl, range),
        );
    }
}
