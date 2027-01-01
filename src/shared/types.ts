import type { AiCustomPrompt, AiSettings, ArticleAiSummary } from "./ai.js";
import type {
    DuplicateArticleWindowDays,
    FeedPollIntervalMinutes,
} from "./feed-options.js";
import type { ArticleOrdering, SortDirection } from "./reading-options.js";
import type { XPostKind, XPostOptions } from "./x.js";

export type ReadingMode = "magazine" | "grouped";
type ExtractionStatus =
    "pending" | "processing" | "complete" | "failed" | "feed";
export type FeedSourceKind = "published" | "web";
export type FeedErrorKind =
    | "network"
    | "http"
    | "timeout"
    | "parse"
    | "inaccessible"
    | "access_blocked"
    | "javascript_timeout"
    | "unsupported_content"
    | "selection_broken";
export interface ArticleMedia {
    provider: "youtube";
    type: "video" | "short";
    embedUrl: string;
    thumbnailUrl: string;
    viewCount: number | null;
}

interface TelegramArticleMediaItem {
    kind: "image" | "video";
    sourceUrl: string;
    posterUrl: string | null;
    aspectRatio: number | null;
}

export interface TelegramArticleMedia {
    items: TelegramArticleMediaItem[];
}

export interface XArticleMedia {
    sourceUrl: string;
    posterUrl: string | null;
    aspectRatio: number | null;
}

export interface Folder {
    id: number;
    parentId: number | null;
    name: string;
    position: number;
    ordering: ArticleOrdering | null;
    sortDirection: SortDirection | null;
    unreadCount: number;
}

export interface Feed {
    xPosts?: XPostOptions;
    includeShorts?: boolean;
    sortDirection: SortDirection | null;
    deliveryError: string | null;
    id: number;
    folderId: number | null;
    title: string;
    feedUrl: string;
    siteUrl: string | null;
    sourceKind: FeedSourceKind;
    webSelectionId?: string;
    lastErrorKind: FeedErrorKind | null;
    lastMatchCount: number | null;
    createdAt: string;
    pollIntervalMinutes: FeedPollIntervalMinutes;
    unreadCount: number;
    totalCount: number;
    paused: boolean;
    refreshing: boolean;
    lastPostAt: string | null;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastHttpStatus: number | null;
    lastError: string | null;
    nextPollAt: string | null;
}

export interface Article {
    xPostKind?: XPostKind;
    id: number;
    // Shared by related rows for the lifetime of an unread queue.
    storyId?: number;
    contentRevision: number;
    // Included when the reader has more than one subscription for this article.
    memberships?: { feedId: number; visible: boolean }[] | undefined;
    feedId: number | null;
    feedTitle: string;
    feedSourceKind: FeedSourceKind;
    folderId: number | null;
    title: string;
    url: string | null;
    author: string | null;
    publishedAt: string | null;
    discoveredAt: string;
    summary: string;
    imageUrl: string | null;
    media: ArticleMedia | null;
    feedContentHtml: string | null;
    contentHtml: string | null;
    contentSource: "article" | "feed" | null;
    extractionStatus: ExtractionStatus;
    extractionError: string | null;
    aiSummary: ArticleAiSummary | null;
    isRead: boolean;
    isSaved: boolean;
    hiddenByRuleIds?: number[] | undefined;
}

export interface YouTubeStatus {
    available: boolean;
    connected: boolean;
    channelTitle: string | null;
    lastSyncAt: string | null;
    nextSyncAt: string | null;
    feedCount: number;
    error: string | null;
}

export interface AppSettings {
    ordering: ArticleOrdering;
    sortDirection: SortDirection;
    groupRelatedArticles: boolean;
    pollIntervalMinutes: FeedPollIntervalMinutes;
    duplicateArticleWindowDays: DuplicateArticleWindowDays;
    singleKeyShortcuts: boolean;
    markReadOnScroll: boolean;
    showYouTubeDescriptions: boolean;
    translationLanguage: string;
    summaryPrompt: string;
    translationPrompt: string;
    customPrompts: AiCustomPrompt[];
}

export interface BootstrapData {
    folders: Folder[];
    feeds: Feed[];
    settings: AppSettings;
    aiSettings: AiSettings;
    counts: {
        unread: number;
        saved: number;
        all: number;
    };
    capabilities: {
        manualRefresh: boolean;
    };
}

export interface ArticlePage {
    articles: Article[];
    nextCursor: string | null;
    anchorIndex: number | null;
    // Earlier members of the first story on a page opened by link.
    storyStartCursor?: string;
    // The last story crosses this page boundary.
    continuesStory?: true;
    // The first page can distinguish removals from stories pushed past the loaded window.
    snapshotId?: string;
    removedIds?: number[];
}

export interface ImportResult {
    imported: number;
    duplicates: number;
    failed: Array<{ title: string; url: string; error: string }>;
}

export interface RefreshResult {
    requested: number;
    refreshingFeedIds: number[];
}
