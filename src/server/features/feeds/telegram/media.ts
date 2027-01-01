import type { PublisherClient } from "../../../network/publisher.js";
import {
    parseTelegramPostMedia,
    type TelegramPostMedia,
    telegramPostEmbedUrl,
} from "./feed.js";

const CACHE_TTL_MS = 60_000;

interface CachedTelegramMedia {
    expiresAt: number;
    items: TelegramPostMedia[];
}

export class TelegramMediaService {
    private readonly cache = new Map<string, CachedTelegramMedia>();

    constructor(
        private readonly publisher: PublisherClient,
        private readonly timeoutMs = 15_000,
    ) {}

    async mediaForPost(postUrl: string): Promise<TelegramPostMedia[]> {
        const cached = this.cache.get(postUrl);
        if (cached && cached.expiresAt > Date.now()) {
            return cached.items;
        }

        const embedUrl = telegramPostEmbedUrl(postUrl);
        if (!embedUrl) {
            throw new Error("Invalid Telegram post URL");
        }
        const response = await this.publisher.read(embedUrl, {
            accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!response.ok) {
            throw new Error(`Telegram post returned HTTP ${response.status}`);
        }

        const items = parseTelegramPostMedia(response.source, postUrl);
        this.cache.set(postUrl, {
            expiresAt: Date.now() + CACHE_TTL_MS,
            items,
        });
        return items;
    }
}
