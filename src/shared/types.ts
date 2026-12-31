import type { ArticleFilters, ArticleQuery } from "./api/inputs.js";
import type { XPostKind, XPostOptions } from "./x.js";

export type {
    ArticleContinuation,
    ArticleFilters,
    ArticleListRequest,
    ArticlePageRequest,
    ArticleQuery,
} from "./api/inputs.js";

export type RegistrationMode = "closed" | "invite" | "open";

export interface InvitationSummary {
    id: string;
    number: number;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
    redeemedAt: string | null;
}

export type InvitationAllowance =
    { kind: "unlimited" } | { kind: "limited"; remaining: 0 | 1 };

export interface InvitationOverview {
    enabled: boolean;
    allowance: InvitationAllowance;
    invitations: InvitationSummary[];
}

export type ArticleState = ArticleFilters["state"];
export const ARTICLE_SEARCH_MAX_LENGTH = 300;
export const ARTICLE_ORDERINGS = ["chronological", "balanced"] as const;
export type ArticleOrdering = (typeof ARTICLE_ORDERINGS)[number];
export const DEFAULT_ARTICLE_ORDERING: ArticleOrdering = "balanced";
export type SortDirection = "newest" | "oldest";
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
export type RuleField =
    "title" | "author" | "summary" | "content" | "media" | "any";
export type RuleAction = "hide" | "keep" | "mark_read" | "hide_content";
export type RuleConditionOperator = "and" | "or";
export type AiProvider = "gemini" | "openai" | "anthropic";
export interface AiRequestCredential {
    provider: AiProvider;
    apiKey: string;
}
export type AiFeature = "article_summary";
export type AiArticleSourceKind = "full" | "feed" | "excerpt";
export const MARK_READ_BATCH_SIZE = 1_000;
export const MARK_READ_AGE_DAYS = [1, 2, 3, 7, 14] as const;
export type MarkReadAgeDays = (typeof MARK_READ_AGE_DAYS)[number];
export const MARK_READ_COUNT_CHANGED =
    "The number of matching unread articles changed. Try again.";

export function markReadCutoff(days: MarkReadAgeDays): string {
    return new Date(Date.now() - days * 86_400_000).toISOString();
}

export const DUPLICATE_ARTICLE_WINDOW_DAYS = [1, 7, 30] as const;
export type DuplicateArticleWindowDays =
    (typeof DUPLICATE_ARTICLE_WINDOW_DAYS)[number];
export const FEED_POLL_INTERVAL_MINUTES = [5, 10, 30, 180, 360, 720] as const;
export type FeedPollIntervalMinutes =
    (typeof FEED_POLL_INTERVAL_MINUTES)[number];

export function normalizeFeedPollInterval(
    minutes: number,
): FeedPollIntervalMinutes {
    return (
        FEED_POLL_INTERVAL_MINUTES.find((interval) => interval >= minutes) ??
        720
    );
}

export interface AiModelOption {
    id: string;
    label: string;
}

interface AiProviderOption {
    id: AiProvider;
    label: string;
    configured: boolean;
    defaultModel: string;
    models: AiModelOption[];
}

export interface AiFeatureSetting {
    provider: AiProvider;
    model: string;
}

export interface AiSettings {
    credentialStorageAvailable: boolean;
    providers: AiProviderOption[];
    features: {
        articleSummary: AiFeatureSetting | null;
    };
}

export interface AiUsage {
    inputTokens: number | null;
    outputTokens: number | null;
}

export interface AiCustomPrompt {
    id: string;
    name: string;
    prompt: string;
}

interface AiGroundingSource {
    uri: string;
    title: string;
}

interface AiGroundingSupport {
    startIndex: number;
    endIndex: number;
    sourceIndices: number[];
}

export interface AiGrounding {
    sources: AiGroundingSource[];
    supports: AiGroundingSupport[];
    searchSuggestionsHtml: string | null;
}

export interface ArticleAiSummary {
    text: string;
    promptId: string | null;
    provider: AiProvider;
    model: string;
    sourceKind: AiArticleSourceKind;
    generatedAt: string;
    usage: AiUsage;
    grounding: AiGrounding | null;
}

export interface ArticleAiTranslation {
    html: string;
    language: string;
    provider: AiProvider;
    model: string;
    sourceKind: AiArticleSourceKind;
    generatedAt: string;
    usage: AiUsage;
}

export interface ArticleCondition {
    field: RuleField;
    pattern: string;
}

export interface ParagraphCondition {
    field: "paragraph";
    pattern: string;
    wholeWords: boolean;
    target: "paragraph" | "section";
}

export type RuleCondition = ArticleCondition | ParagraphCondition;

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

export interface SessionUser {
    id: string;
    username: string;
    hasPassword: boolean;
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
    lastErrorKind: FeedErrorKind | null;
    lastMatchCount: number | null;
    createdAt: string;
    pollIntervalMinutes: number;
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

export interface FeedEntryDate {
    publishedAt: string | null;
    // Ordering only. The original post keeps its own publication date.
    xRepostSortAt?: string | null;
}

export interface FeedPreviewArticle extends FeedEntryDate {
    isShort?: boolean;
    xPostKind?: XPostKind;
    xThreadSize?: number;
    title: string;
    url: string | null;
    author: string | null;
    summary: string;
    imageUrl: string | null;
}

export interface FeedPreviewEntries {
    totalArticles: number;
    articles: FeedPreviewArticle[];
}

export interface FeedPreview extends FeedPreviewEntries {
    feedUrl: string;
    title: string;
    siteUrl: string | null;
    xExtras?: { replies: FeedPreviewEntries; retweets: FeedPreviewEntries };
    shorts?: FeedPreviewEntries;
}

interface PublishedFeedDiscovery {
    kind: "published";
    preview: FeedPreview;
}

export interface WebPageFeedDiscovery {
    kind: "web_page";
    pageUrl: string;
    title: string;
}

export type FeedDiscoveryResult = PublishedFeedDiscovery | WebPageFeedDiscovery;

export type WebFeedField =
    "title" | "link" | "date" | "author" | "summary" | "image";

export interface WebFeedSelectors {
    item: string;
    title: string;
    link: string;
    date: string | null;
    author: string | null;
    summary: string | null;
    image: string | null;
}

export interface WebFeedConfig {
    pageUrl: string;
    selectors: WebFeedSelectors;
}

export interface WebFeedCandidate {
    id: string;
    label: string;
    itemCount: number;
    availableFields: WebFeedField[];
    config: WebFeedConfig;
    articles: FeedPreviewArticle[];
}

export interface WebFeedAnalysis {
    pageUrl: string;
    title: string;
    snapshotId: string;
    messageToken: string;
    candidates: WebFeedCandidate[];
    suggestedCandidateIds: string[];
    selectedCandidateId: string | null;
    savedSelectionMatched: boolean;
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

export interface RulePreview {
    // Only the first page scans the entire selection to count matches.
    total?: number;
    matchedCount?: number;
    nextCursor?: { feedId: number; articleId: number };
    blockCount?: number;
    matches: (Pick<Article, "id" | "title" | "feedTitle"> & {
        excerpt?: string;
    })[];
}

export interface Rule {
    id: number;
    name: string;
    feedId: number | null;
    folderId: number | null;
    conditions: RuleCondition[];
    conditionOperator: RuleConditionOperator;
    action: RuleAction;
    enabled: boolean;
    matchedCount: number;
    createdAt: string;
    updatedAt: string;
}

export interface AppSettings {
    ordering: ArticleOrdering;
    sortDirection: SortDirection;
    groupRelatedArticles: boolean;
    pollIntervalMinutes: number;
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

export function articleMatchesState(
    article: Article,
    state: ArticleState,
): boolean {
    if (state === "hidden") {
        return Boolean(article.hiddenByRuleIds);
    }
    if (state === "unread") {
        return !article.isRead;
    }
    if (state === "read") {
        return article.isRead;
    }
    if (state === "saved") {
        return article.isSaved;
    }
    return true;
}

export const MAX_ARTICLE_PAGE_SIZE = 500;

// Opening a single feed in Grouped view shows its complete reading queue.
export function groupsByFeed({ groupBy, feedId }: ArticleQuery) {
    return groupBy === "feed" && feedId === undefined;
}

export function articlePageSize({ limit = 200 }: ArticleQuery) {
    return Math.max(1, Math.min(limit, MAX_ARTICLE_PAGE_SIZE));
}

export interface OlderArticleQuery extends ArticleFilters {
    olderThan: string;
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
