import type { AiSettings } from "../shared/ai.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../shared/api/operations.js";
import { WEB_FEED_POLL_INTERVAL_MINUTES } from "../shared/feed-options.js";
import type { FeedChoices } from "../shared/feed-preview.js";
import type { LocalAccount } from "../shared/local-account.js";
import type { Rule } from "../shared/rules.js";
import type { AppSettings, Article, Feed, Folder } from "../shared/types.js";

export type DemoHandlers = {
    [K in ApiOperation]: (payload: ApiInput<K>) => ApiOutput<K>;
};

export interface DemoData {
    account: LocalAccount;
    articles: Article[];
    feeds: Feed[];
    folders: Folder[];
    rules: Rule[];
    settings: AppSettings;
    aiSettings: AiSettings;
    samples: Map<
        number,
        { digest: string; french: string; fullFrench: string | undefined }
    >;
}

export function idAfter(items: Array<{ id: number }>): number {
    return Math.max(0, ...items.map((item) => item.id)) + 1;
}

export function createDemoFeed(
    source: Pick<
        Feed,
        | "id"
        | "title"
        | "feedUrl"
        | "siteUrl"
        | "folderId"
        | "sourceKind"
        | "createdAt"
        | "pollIntervalMinutes"
        | "lastMatchCount"
        | "paused"
    > &
        FeedChoices,
): Feed {
    return {
        ...source,
        pollIntervalMinutes:
            source.sourceKind === "web"
                ? WEB_FEED_POLL_INTERVAL_MINUTES
                : source.pollIntervalMinutes,
        sortDirection: null,
        deliveryError: null,
        lastErrorKind: null,
        unreadCount: 0,
        totalCount: 0,
        refreshing: false,
        lastPostAt: null,
        lastAttemptAt: source.createdAt,
        lastSuccessAt: source.createdAt,
        lastHttpStatus: 200,
        lastError: null,
        nextPollAt: null,
    };
}
