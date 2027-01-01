import type { AiSettings } from "../shared/ai.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../shared/api/operations.js";
import type { FeedChoices } from "../shared/feed-preview.js";
import type {
    AppSettings,
    Article,
    Feed,
    Folder,
    Rule,
} from "../shared/types.js";
import { DEFAULT_X_POSTS, xTimeline } from "../shared/x.js";
import { youtubeFeedChannelId } from "../shared/youtube.js";

export type DemoHandlers = {
    [K in ApiOperation]: (payload: ApiInput<K>) => ApiOutput<K>;
};

export interface DemoData {
    account: {
        session: ApiOutput<"session">;
        authConfig: ApiOutput<"authConfig">;
        passkeys: ApiOutput<"passkeys">;
        invitations: ApiOutput<"invitations">;
    };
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

export function demoFeedChoices(
    feedUrl: string,
    choices: FeedChoices,
): FeedChoices {
    if (xTimeline(feedUrl)) {
        return { xPosts: { ...(choices.xPosts ?? DEFAULT_X_POSTS) } };
    }
    if (youtubeFeedChannelId(feedUrl)) {
        return { includeShorts: choices.includeShorts ?? false };
    }
    return {};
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
