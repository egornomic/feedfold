import type { TelegramPostMedia } from "../../../../shared/telegram.js";
import type { PublisherClient } from "../../../network/publisher.js";
import { cachedPostMedia } from "../post-media.js";
import { parseTelegramPostMedia, telegramPostEmbedUrl } from "./feed.js";

export class TelegramMediaService {
    constructor(
        private readonly publisher: PublisherClient,
        private readonly timeoutMs = 15_000,
    ) {}

    readonly mediaForPost = cachedPostMedia(
        async (postUrl): Promise<TelegramPostMedia[]> => {
            const embedUrl = telegramPostEmbedUrl(postUrl);
            if (!embedUrl) {
                throw new Error("Invalid Telegram post URL");
            }
            const response = await this.publisher.read(embedUrl, {
                accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                signal: AbortSignal.timeout(this.timeoutMs),
            });
            if (!response.ok) {
                throw new Error(
                    `Telegram post returned HTTP ${response.status}`,
                );
            }

            return parseTelegramPostMedia(response.source, postUrl);
        },
    );
}
