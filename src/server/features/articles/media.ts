import { telegramPostIdentity } from "../../../shared/telegram.js";
import { xVideoPostIds } from "../../../shared/x.js";
import { ApplicationApiError, requireResource } from "../../errors.js";
import { QuotaExceededError } from "../../quota.js";
import type { ApplicationServices } from "../../runtime/application-runtime.js";

export class ArticleMediaService {
    constructor(
        private readonly services: Pick<
            ApplicationServices,
            "database" | "telegramMediaService" | "xMediaService"
        >,
    ) {}

    async telegramItems(userId: number, articleId: number) {
        const { database, telegramMediaService } = this.services;
        const article = database.articles.getArticle(userId, articleId);
        if (!article?.url || !telegramPostIdentity(article.url)) {
            throw new ApplicationApiError(404, "Telegram media was not found.");
        }
        database.quotas.consume("media_proxy", userId);
        try {
            return await telegramMediaService.mediaForPost(article.url);
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            throw new ApplicationApiError(
                502,
                "Telegram media is temporarily unavailable. Try again.",
            );
        }
    }

    async telegramPreviewUrl(
        userId: number,
        articleId: number,
    ): Promise<string> {
        const first = (await this.telegramItems(userId, articleId))[0];
        return requireResource(
            first?.posterUrl ?? first?.url,
            "Telegram media",
        );
    }

    async xMedia(userId: number, articleId: number, postId: string) {
        const { database, xMediaService } = this.services;
        const article = database.articles.getArticle(userId, articleId);
        const postIds = article
            ? xVideoPostIds(article.url, article.feedContentHtml)
            : [];
        if (!postIds.includes(postId)) {
            throw new ApplicationApiError(404, "X video was not found.");
        }
        database.quotas.consume("media_proxy", userId);
        try {
            return await xMediaService.mediaForPost(postId);
        } catch (error) {
            if (error instanceof QuotaExceededError) {
                throw error;
            }
            throw new ApplicationApiError(
                502,
                "X video is temporarily unavailable. Try again.",
            );
        }
    }
}
