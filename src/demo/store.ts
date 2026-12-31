import {
    applyCustomPromptChanges,
    PROMPT_CONFLICT,
} from "../shared/ai-prompts.js";
import type { FeedUpdateInput } from "../shared/api/inputs.js";
import type {
    ApiInput,
    ApiOperation,
    ApiOutput,
} from "../shared/api/operations.js";
import {
    articleOrdering,
    type ReadingOrder,
    savedStream,
} from "../shared/article-ordering.js";
import { ArticleSnapshots } from "../shared/article-page.js";
import {
    assertRuleAction,
    previewRule,
    type RuleArticle,
    ruleDefinitionChanged,
    ruleMatcher,
} from "../shared/article-rules.js";
import {
    articleSearchColumns,
    articleSearchText,
    articleTextMatcher,
} from "../shared/article-search.js";
import {
    folderBranchIds,
    folderPath,
    ruleScope,
    validFolderParent,
} from "../shared/folder-tree.js";
import {
    averagePostingGap,
    recentPostTimes,
} from "../shared/posting-frequency.js";
import {
    type AiProvider,
    type AiSettings,
    type Article,
    type ArticleAiSummary,
    type ArticlePage,
    type ArticlePageRequest,
    type ArticleQuery,
    articleMatchesState,
    type Feed,
    type Folder,
    MARK_READ_COUNT_CHANGED,
    markReadCutoff,
    type OlderArticleQuery,
    type Rule,
    type SessionUser,
    type WebFeedAnalysis,
} from "../shared/types.js";
import {
    createDemoData,
    DEMO_RELEASE_ARTICLE_ID,
    type DemoData,
} from "./fixtures.js";

const DEMO_USER: SessionUser = {
    id: "demo",
    username: "demo",
    hasPassword: false,
};

function searchableArticle(article: Article): RuleArticle {
    return {
        loadContent: () => article,
        title: article.title,
        author: article.author ?? "",
        summary: article.summary,
        media: article.media,
        get feed_text() {
            return articleSearchText(article.feedContentHtml);
        },
        get content_text() {
            return articleSearchText(article.contentHtml);
        },
    };
}

function clone<T>(value: T): T {
    return structuredClone(value);
}

function idAfter(items: Array<{ id: number }>): number {
    return Math.max(0, ...items.map((item) => item.id)) + 1;
}

function titleFromUrl(value: string): string {
    try {
        const hostname = new URL(value).hostname.replace(/^www\./, "");
        const [label = ""] = hostname.split(".");
        return label
            .split(/[-_]/)
            .filter(Boolean)
            .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
            .join(" ");
    } catch {
        return "New feed";
    }
}

function accountManagementUnavailable(): never {
    throw new Error("Account management is unavailable in the demo.");
}

export class DemoStore {
    private readonly snapshots = new ArticleSnapshots();
    private readonly data: DemoData;
    private readonly savedAt = new Map<number, number>();
    private readonly recentReads = new Set<number>();
    private saveSequence = 0;
    private nextFeedId: number;
    private nextFolderId: number;
    private nextRuleId: number;

    constructor(
        private readonly now = new Date(),
        data = createDemoData(now),
    ) {
        this.data = data;
        this.nextFeedId = idAfter(data.feeds);
        this.nextFolderId = idAfter(data.folders);
        this.nextRuleId = idAfter(data.rules);
        for (const article of data.articles) {
            if (article.isSaved) {
                this.savedAt.set(article.id, ++this.saveSequence);
            }
        }
        for (const rule of this.data.rules) {
            this.applyReadRule(rule, this.data.articles);
        }
    }

    session(): SessionUser {
        return clone(DEMO_USER);
    }

    private feedDetails(feed: Feed, visible: Article[]): Feed {
        const lastPostAt = this.data.articles
            .filter((article) => article.feedId === feed.id)
            .map((article) => article.publishedAt ?? article.discoveredAt)
            .sort()
            .at(-1);
        return {
            ...feed,
            unreadCount: visible.filter((article) => !article.isRead).length,
            totalCount: visible.length,
            lastPostAt: lastPostAt ?? null,
        };
    }

    bootstrap() {
        const visibleArticles = this.filteredArticles({ state: "all" });
        const byFeed = Map.groupBy(
            visibleArticles,
            (article) => article.feedId,
        );
        const feeds = this.data.feeds.map((feed) =>
            this.feedDetails(feed, byFeed.get(feed.id) ?? []),
        );
        const folders = this.data.folders.map((folder) => {
            const folderIds = this.folderBranchIds(folder.id);
            return {
                ...folder,
                unreadCount: visibleArticles.filter(
                    (article) =>
                        !article.isRead &&
                        article.folderId !== null &&
                        folderIds.has(article.folderId),
                ).length,
            };
        });

        return clone({
            feeds,
            folders,
            settings: this.data.settings,
            aiSettings: this.data.aiSettings,
            counts: {
                unread: visibleArticles.filter((article) => !article.isRead)
                    .length,
                saved: this.data.articles.filter((article) => article.isSaved)
                    .length,
                all: visibleArticles.length,
            },
            capabilities: {
                manualRefresh: true,
            },
        });
    }

    articles(request: ArticlePageRequest): ArticlePage {
        const {
            entries,
            query: _query,
            ...page
        } = this.snapshots.page(
            1,
            request,
            (query) => this.readingOrder(query),
            (query, ids) => this.filteredArticles(query, new Set(ids)),
        );
        return clone({
            articles: entries.map((article) => ({
                ...this.withHiddenRules(article),
                feedContentHtml: null,
                contentHtml: null,
                aiSummary: null,
            })),
            ...page,
        });
    }

    private readingOrder(query: ArticleQuery): ReadingOrder {
        const articles = this.filteredArticles(query);
        const saved = query.state === "saved";
        const { orderFeed, direction } = articleOrdering(
            this.data.settings,
            this.data.folders,
            query,
        );
        const byFeed = Map.groupBy(
            this.data.articles,
            (article) => article.feedId,
        );
        const streams = new Map(
            this.data.feeds.map((feed) => [
                feed.id,
                orderFeed(feed, () => {
                    const dates = (byFeed.get(feed.id) ?? []).map(
                        (article) =>
                            article.publishedAt ?? article.discoveredAt,
                    );
                    return averagePostingGap(
                        recentPostTimes(dates, this.now.toISOString()),
                    );
                }),
            ]),
        );
        const entries = articles.map((article) => {
            const published =
                article.id === DEMO_RELEASE_ARTICLE_ID
                    ? Number.MAX_SAFE_INTEGER
                    : Date.parse(article.publishedAt ?? article.discoveredAt);
            return {
                id: article.id,
                feedId: article.feedId,
                order: saved
                    ? savedStream
                    : (streams.get(article.feedId ?? 0) ?? savedStream),
                sortAt: saved ? (this.savedAt.get(article.id) ?? 0) : published,
            };
        });
        const headline = (article: Article) => ({
            id: article.id,
            title: article.title,
            url: article.url,
            sourceId: article.feedId ?? 0,
            date: article.publishedAt ?? article.discoveredAt,
            hasMedia: !!article.media,
        });
        return {
            entries,
            direction,
            groupRelatedArticles: this.data.settings.groupRelatedArticles,
            loadHeadlines: (ids) => {
                const selected = new Set(ids);
                return articles
                    .filter((row) => selected.has(row.id))
                    .map(headline);
            },
            recentReads: () => ({
                read: this.filteredArticles(
                    { state: "read" },
                    this.recentReads,
                ).map(headline),
                now: this.now.getTime(),
            }),
        };
    }

    article(id: number): Article {
        return clone(this.withHiddenRules(this.requireArticle(id)));
    }

    updateArticleState(
        id: number,
        state: { isRead?: boolean; isSaved?: boolean },
    ): Article {
        const article = this.requireArticle(id);
        if (state.isRead !== undefined && state.isRead !== article.isRead) {
            article.isRead = state.isRead;
            if (state.isRead) {
                this.recentReads.add(id);
            } else {
                this.recentReads.delete(id);
            }
        }
        if (state.isSaved !== undefined && state.isSaved !== article.isSaved) {
            if (state.isSaved) {
                this.savedAt.set(id, ++this.saveSequence);
            } else {
                this.savedAt.delete(id);
            }
            article.isSaved = state.isSaved;
        }
        if (article.feedId === null && !article.isSaved) {
            this.data.articles.splice(this.data.articles.indexOf(article), 1);
        }
        return clone(this.withHiddenRules(article));
    }

    previewMarkRead({
        olderThanDays,
        ...filters
    }: ApiInput<"previewMarkRead">): ApiOutput<"previewMarkRead"> {
        const olderThan = markReadCutoff(olderThanDays);
        return {
            count: this.olderUnreadArticles({ ...filters, olderThan }).length,
            olderThan,
        };
    }

    markRead(request: ApiInput<"markRead">): { updated: number } {
        const articles =
            "articleIds" in request
                ? this.unreadArticlesById(request.articleIds)
                : this.olderUnreadArticles(request);
        if (
            "confirmedCount" in request &&
            articles.length > 0 &&
            articles.length !== request.confirmedCount
        ) {
            throw new Error(MARK_READ_COUNT_CHANGED);
        }
        for (const article of articles) {
            article.isRead = true;
            if ("opened" in request && request.opened) {
                this.recentReads.add(article.id);
            }
        }

        return { updated: articles.length };
    }

    private unreadArticlesById(articleIds: number[]): Article[] {
        const ids = new Set(articleIds);
        return this.data.articles.filter(
            (article) => !article.isRead && ids.has(article.id),
        );
    }

    private olderUnreadArticles(query: OlderArticleQuery): Article[] {
        const cutoff = Date.parse(query.olderThan);
        return this.filteredArticles(query).filter(
            (article) =>
                !article.isRead &&
                Date.parse(article.publishedAt ?? article.discoveredAt) <
                    cutoff,
        );
    }

    analyzeWebPage(
        url: string,
        selectedCandidateId: string | null = null,
    ): WebFeedAnalysis {
        const candidateId = "demo-articles";
        return {
            pageUrl: url,
            title: titleFromUrl(url),
            snapshotId: "demo-snapshot",
            messageToken: "demo-message",
            candidates: [
                {
                    id: candidateId,
                    label: "Articles",
                    itemCount: 3,
                    availableFields: [
                        "title",
                        "link",
                        "date",
                        "author",
                        "summary",
                        "image",
                    ],
                    config: {
                        pageUrl: url,
                        selectors: {
                            item: "article",
                            title: "h2",
                            link: "a",
                            date: "time",
                            author: ".author",
                            summary: "p",
                            image: "img",
                        },
                    },
                    articles: this.data.articles.slice(0, 3).map((article) => ({
                        title: article.title,
                        url: article.url,
                        author: article.author,
                        publishedAt: article.publishedAt,
                        summary: article.summary,
                        imageUrl: article.imageUrl,
                    })),
                },
            ],
            suggestedCandidateIds: [candidateId],
            selectedCandidateId,
            savedSelectionMatched: selectedCandidateId !== null,
        };
    }

    feed(id: number): Feed {
        return this.feedDetails(
            this.requireFeed(id),
            this.filteredArticles({ state: "all", feedId: id }),
        );
    }

    updateFeed(id: number, input: FeedUpdateInput): Feed {
        const feed = this.requireFeed(id);
        const previousFolderId = feed.folderId;
        Object.assign(feed, input);
        const articles = this.data.articles.filter(
            (article) => article.feedId === id,
        );
        for (const article of articles) {
            article.feedTitle = feed.title;
            article.folderId = feed.folderId;
        }
        if (feed.folderId !== previousFolderId) {
            this.applyNewFolderRules(previousFolderId, feed.folderId, articles);
        }
        return this.feed(id);
    }

    deleteFeed(id: number): void {
        const index = this.data.feeds.findIndex((feed) => feed.id === id);
        if (index < 0) {
            throw new Error("The demo feed no longer exists.");
        }
        this.data.feeds.splice(index, 1);
        this.data.articles.splice(
            0,
            this.data.articles.length,
            ...this.data.articles.filter(
                (article) => article.feedId !== id || article.isSaved,
            ),
        );
        for (const article of this.data.articles) {
            if (article.feedId === id) {
                article.feedId = null;
                article.folderId = null;
            }
        }
        this.data.rules.splice(
            0,
            this.data.rules.length,
            ...this.data.rules.filter((rule) => rule.feedId !== id),
        );
    }

    private aiSettings(): AiSettings {
        return clone(this.data.aiSettings);
    }

    setProviderConfigured(
        providerId: AiProvider,
        configured: boolean,
    ): AiSettings {
        const provider = this.data.aiSettings.providers.find(
            (option) => option.id === providerId,
        );
        if (provider) {
            provider.configured = configured;
        }
        return this.aiSettings();
    }

    exportOpml(): string {
        const xml = document.implementation.createDocument(null, "opml");
        const root = xml.documentElement;
        root.setAttribute("version", "2.0");
        const head = root.appendChild(xml.createElement("head"));
        head.appendChild(xml.createElement("title")).textContent =
            "feedfold demo";
        const body = root.appendChild(xml.createElement("body"));
        for (const feed of this.data.feeds) {
            const outline = body.appendChild(xml.createElement("outline"));
            outline.setAttribute("text", feed.title);
            outline.setAttribute("title", feed.title);
            outline.setAttribute("type", "rss");
            outline.setAttribute("xmlUrl", feed.feedUrl);
        }
        return new XMLSerializer().serializeToString(xml);
    }

    invoke<K extends ApiOperation>(
        operation: K,
        payload: ApiInput<NoInfer<K>>,
    ): ApiOutput<K> {
        return this.handlers[operation](payload);
    }

    private readonly handlers: {
        [K in ApiOperation]: (payload: ApiInput<K>) => ApiOutput<K>;
    } = {
        session: () => ({ user: this.session() }),
        login: () => ({ user: this.session() }),
        register: () => ({ user: this.session() }),
        authConfig: () => ({
            registrationAvailable: false,
            registrationMode: "closed",
            passkeysAvailable: false,
        }),
        invitations: () => ({
            enabled: false,
            allowance: { kind: "limited", remaining: 0 },
            invitations: [],
        }),
        passkeys: () => ({ passkeys: [], hasPassword: false }),
        logout: () => undefined,
        deleteAccount: () => undefined,
        createInvitation: accountManagementUnavailable,
        revokeInvitation: accountManagementUnavailable,
        changePassword: accountManagementUnavailable,
        removePassword: accountManagementUnavailable,
        passkeySignupOptions: accountManagementUnavailable,
        completePasskeySignup: accountManagementUnavailable,
        stepUpPassword: accountManagementUnavailable,
        stepUpPasskeyOptions: accountManagementUnavailable,
        stepUpPasskey: accountManagementUnavailable,
        passkeyRegistrationOptions: accountManagementUnavailable,
        registerPasskey: accountManagementUnavailable,
        renamePasskey: accountManagementUnavailable,
        deletePasskey: accountManagementUnavailable,
        passkeyAuthenticationOptions: accountManagementUnavailable,
        passkeyLogin: accountManagementUnavailable,
        bootstrap: () => this.bootstrap(),
        articles: (query) =>
            this.articles(
                "cursor" in query
                    ? query
                    : { ...query, state: query.state ?? "unread" },
            ),
        article: ({ id }) => this.article(id),
        loadFullContent: ({ id }) => this.article(id),
        telegramArticleMedia: () => ({ items: [] }),
        xArticleMedia: () => ({
            sourceUrl: "",
            posterUrl: null,
            aspectRatio: null,
        }),
        summarizeArticle: ({ id, promptId }) => {
            const article = this.requireArticle(id);
            const text =
                promptId === "clipping"
                    ? `> ${article.summary}\n\n— *${article.feedTitle}*`
                    : (this.data.samples.get(id)?.digest ?? article.summary);
            const summary: ArticleAiSummary = {
                text,
                promptId,
                provider: "openai",
                model: "demo",
                sourceKind: article.contentHtml ? "full" : "feed",
                generatedAt: new Date().toISOString(),
                usage: { inputTokens: null, outputTokens: null },
                grounding: null,
            };
            article.aiSummary = summary;
            return clone(summary);
        },
        translateArticle: ({ id, sourceKind }) => {
            const article = this.requireArticle(id);
            const language = this.data.settings.translationLanguage;
            const sample = this.data.samples.get(id);
            const full = sourceKind === "full";
            const french = full ? sample?.fullFrench : sample?.french;
            return {
                html:
                    language.toLowerCase() === "french" && french
                        ? french
                        : "<p><em>The demo includes French translations only. " +
                          "Choose French in Settings → Reading to try one.</em></p>" +
                          ((full
                              ? article.contentHtml
                              : article.feedContentHtml) ?? ""),
                language,
                provider: "openai",
                model: "demo",
                sourceKind,
                generatedAt: new Date().toISOString(),
                usage: { inputTokens: null, outputTokens: null },
            };
        },
        updateArticleState: ({ id, state }) =>
            this.updateArticleState(id, state),
        previewMarkRead: (request) => this.previewMarkRead(request),
        markRead: (request) => this.markRead(request),
        refresh: ({ feedIds }) => {
            const active = this.data.feeds.filter(
                (feed) =>
                    !feed.paused && (!feedIds || feedIds.includes(feed.id)),
            );
            const now = new Date().toISOString();
            for (const feed of active) {
                feed.lastAttemptAt = now;
                if (!feed.lastErrorKind && !feed.deliveryError) {
                    feed.lastSuccessAt = now;
                }
            }
            return { requested: active.length, refreshingFeedIds: [] };
        },
        discoverFeed: ({ url }) => {
            const title = titleFromUrl(url);
            return {
                kind: "published",
                preview: {
                    feedUrl: url,
                    title,
                    siteUrl: url,
                    totalArticles: 3,
                    articles: this.data.articles.slice(0, 3).map((article) => ({
                        title: article.title,
                        url: article.url,
                        author: article.author,
                        publishedAt: article.publishedAt,
                        summary: article.summary,
                        imageUrl: article.imageUrl,
                    })),
                },
            };
        },
        analyzeWebPage: ({ url }) => this.analyzeWebPage(url),
        createFeed: (input) => {
            const now = new Date().toISOString();
            const title =
                input.title?.trim() ||
                titleFromUrl(input.siteUrl ?? input.feedUrl);
            const feed: Feed = {
                id: this.nextFeedId++,
                folderId: input.folderId ?? null,
                sortDirection: null,
                deliveryError: null,
                title,
                feedUrl: input.feedUrl,
                siteUrl: input.siteUrl ?? null,
                sourceKind: input.sourceKind,
                lastErrorKind: null,
                lastMatchCount: input.sourceKind === "web" ? 3 : null,
                createdAt: now,
                pollIntervalMinutes: this.data.settings.pollIntervalMinutes,
                unreadCount: 0,
                totalCount: 0,
                paused:
                    input.sourceKind === "published" && (input.paused ?? false),
                refreshing: false,
                lastPostAt: null,
                lastAttemptAt: now,
                lastSuccessAt: now,
                lastHttpStatus: 200,
                lastError: null,
                nextPollAt: null,
            };
            this.data.feeds.push(feed);
            return clone(feed);
        },
        feed: ({ id }) => this.feed(id),
        updateFeed: ({ id, input }) => this.updateFeed(id, input),
        deleteFeed: ({ id }) => this.deleteFeed(id),
        analyzeWebFeed: ({ id }) => {
            const feed = this.requireFeed(id);
            return this.analyzeWebPage(
                feed.siteUrl ?? feed.feedUrl,
                "demo-articles",
            );
        },
        updateWebFeedSelection: ({ id }) => this.feed(id),
        createFolder: (input) => {
            const parentId = input.parentId ?? null;
            if (parentId !== null) {
                this.requireFolder(parentId);
            }
            const siblings = this.data.folders.filter(
                (folder) => folder.parentId === parentId,
            );
            const folder: Folder = {
                id: this.nextFolderId++,
                parentId,
                name: input.name,
                position:
                    input.position ??
                    Math.max(
                        -1,
                        ...siblings.map((sibling) => sibling.position),
                    ) + 1,
                ordering: input.ordering ?? null,
                sortDirection: input.sortDirection ?? null,
                unreadCount: 0,
            };
            this.data.folders.push(folder);
            return clone(folder);
        },
        updateFolder: ({ id, input }) => {
            const folder = this.requireFolder(id);
            if (input.parentId !== undefined) {
                if (input.parentId !== null) {
                    this.requireFolder(input.parentId);
                }
                if (!validFolderParent(id, input.parentId, this.data.folders)) {
                    throw new Error("Choose a parent outside this folder.");
                }
            }
            const previousParentId = folder.parentId;
            Object.assign(folder, input);
            if (folder.parentId !== previousParentId) {
                const branch = this.folderBranchIds(id);
                this.applyNewFolderRules(
                    previousParentId,
                    folder.parentId,
                    this.data.articles.filter(
                        (article) =>
                            article.folderId !== null &&
                            branch.has(article.folderId),
                    ),
                );
            }
            return clone(folder);
        },
        deleteFolder: ({ id }) => {
            const folder = this.requireFolder(id);
            this.data.folders.splice(this.data.folders.indexOf(folder), 1);
            this.data.rules = this.data.rules.filter(
                (rule) => rule.folderId !== id,
            );
            for (const child of this.data.folders) {
                if (child.parentId === id) {
                    child.parentId = null;
                }
            }
            for (const feed of this.data.feeds) {
                if (feed.folderId === id) {
                    this.updateFeed(feed.id, { folderId: null });
                }
            }
        },
        rules: () => ({
            rules: this.data.rules.map((rule) => this.ruleWithCount(rule)),
        }),
        previewRule: (input) => {
            const { cursor } = input;
            const articles = this.data.articles
                .filter(this.ruleScope(input))
                .filter(
                    ({ feedId, id }) =>
                        !cursor ||
                        feedId > cursor.feedId ||
                        (feedId === cursor.feedId && id >= cursor.articleId),
                )
                .sort((a, b) => a.feedId - b.feedId || a.id - b.id);
            return previewRule(articles, input, searchableArticle);
        },
        createRule: (input) => {
            assertRuleAction(input);
            const now = new Date().toISOString();
            const rule: Rule = {
                id: this.nextRuleId++,
                ...input,
                feedId: input.feedId ?? null,
                folderId: input.folderId ?? null,
                enabled: input.enabled ?? true,
                matchedCount: 0,
                createdAt: now,
                updatedAt: now,
            };
            this.data.rules.push(rule);
            this.applyReadRule(rule, this.data.articles);
            return this.ruleWithCount(rule);
        },
        updateRule: ({ id, input }) => {
            const rule = this.data.rules.find(
                (candidate) => candidate.id === id,
            );
            if (!rule) {
                throw new Error("The demo rule no longer exists.");
            }
            const next = {
                ...rule,
                ...input,
                updatedAt: new Date().toISOString(),
            };
            assertRuleAction(next);
            const reapply =
                rule.enabled !== next.enabled ||
                ruleDefinitionChanged(rule, next);
            Object.assign(rule, next);
            if (reapply) {
                this.applyReadRule(rule, this.data.articles);
            }
            return this.ruleWithCount(rule);
        },
        deleteRule: ({ id }) => {
            const index = this.data.rules.findIndex((rule) => rule.id === id);
            if (index < 0) {
                throw new Error("The demo rule no longer exists.");
            }
            this.data.rules.splice(index, 1);
        },
        updateSettings: ({ customPromptChanges, ...input }) => {
            if (customPromptChanges) {
                const prompts = applyCustomPromptChanges(
                    this.data.settings.customPrompts,
                    customPromptChanges,
                );
                if (!prompts) {
                    throw new Error(PROMPT_CONFLICT);
                }
                this.data.settings.customPrompts = prompts;
            }
            Object.assign(this.data.settings, input);
            return clone(this.data.settings);
        },
        updateAiFeature: ({ feature, input }) => {
            if (feature === "article_summary") {
                const provider = this.data.aiSettings.providers.find(
                    (option) => option.id === input.provider,
                );
                this.data.aiSettings.features.articleSummary = {
                    provider: input.provider,
                    model: input.model ?? provider?.defaultModel ?? "demo",
                };
            }
            return this.aiSettings();
        },
        saveAiProviderKey: ({ provider }) =>
            this.setProviderConfigured(provider, true),
        deleteAiProviderKey: ({ provider }) =>
            this.setProviderConfigured(provider, false),
        importOpml: () => {
            throw new Error("OPML import is unavailable in the demo.");
        },
        exportOpml: () => this.exportOpml(),
    };

    private hiddenRuleIds(article: Article): number[] {
        const rules = this.data.rules.filter(
            (rule) => rule.enabled && this.ruleScope(rule)(article),
        );
        const values = searchableArticle(article);
        const keep = rules.filter((rule) => rule.action === "keep");
        const kept = keep.some((rule) => ruleMatcher(rule)(values));
        return rules
            .filter((rule) =>
                rule.action === "keep"
                    ? !kept
                    : rule.action === "hide" && ruleMatcher(rule)(values),
            )
            .map((rule) => rule.id);
    }

    private withHiddenRules(article: Article): Article {
        const hiddenByRuleIds = this.hiddenRuleIds(article);
        return hiddenByRuleIds.length
            ? { ...article, hiddenByRuleIds }
            : article;
    }

    private filteredArticles(
        query: ArticleQuery,
        ids?: ReadonlySet<number>,
    ): Article[] {
        const folderIds =
            query.folderId === undefined
                ? null
                : this.folderBranchIds(query.folderId);
        const contains = query.search ? articleTextMatcher(query.search) : null;
        return this.data.articles.filter((article) => {
            if (ids && !ids.has(article.id)) {
                return false;
            }
            if (query.state !== "saved" && article.feedId === null) {
                return false;
            }
            if (query.feedId !== undefined && article.feedId !== query.feedId) {
                return false;
            }
            if (
                folderIds &&
                (article.folderId === null || !folderIds.has(article.folderId))
            ) {
                return false;
            }
            if (article.id === query.anchorId && query.state !== "hidden") {
                return true;
            }
            if (query.state !== "saved") {
                const hidden = this.hiddenRuleIds(article).length > 0;
                if (hidden !== (query.state === "hidden")) {
                    return false;
                }
            }
            if (
                query.state !== "hidden" &&
                !articleMatchesState(article, query.state)
            ) {
                return false;
            }
            if (!contains) {
                return true;
            }
            const values = searchableArticle(article);
            return articleSearchColumns.some((column) =>
                contains(values[column]),
            );
        });
    }

    private ruleScope(rule: Pick<Rule, "feedId" | "folderId">) {
        const applies = ruleScope(rule, this.data.folders);
        return (article: Article): article is Article & { feedId: number } =>
            article.feedId !== null && applies(article);
    }

    private ruleWithCount(rule: Rule): Rule {
        const applies = this.ruleScope(rule);
        const matches = ruleMatcher(rule);
        return clone({
            ...rule,
            matchedCount: this.data.articles.filter(
                (article) =>
                    applies(article) && matches(searchableArticle(article)),
            ).length,
        });
    }

    private applyReadRule(rule: Rule, articles: Article[]): void {
        if (!rule.enabled || rule.action !== "mark_read") {
            return;
        }
        const applies = this.ruleScope(rule);
        const matches = ruleMatcher(rule);
        for (const article of articles) {
            if (applies(article) && matches(searchableArticle(article))) {
                article.isRead = true;
            }
        }
    }

    private applyNewFolderRules(
        previousParentId: number | null,
        parentId: number | null,
        articles: Article[],
    ): void {
        const previous = new Set(
            folderPath(previousParentId, this.data.folders),
        );
        const added = folderPath(parentId, this.data.folders).filter(
            (folder) => !previous.has(folder),
        );
        for (const rule of this.data.rules) {
            if (
                rule.folderId !== null &&
                added.some((folder) => folder.id === rule.folderId)
            ) {
                this.applyReadRule(rule, articles);
            }
        }
    }

    private folderBranchIds(rootId: number): Set<number> {
        return folderBranchIds(rootId, this.data.folders);
    }

    private requireArticle(id: number): Article {
        const article = this.data.articles.find(
            (candidate) => candidate.id === id,
        );
        if (!article) {
            throw new Error("The demo article no longer exists.");
        }
        return article;
    }

    private requireFeed(id: number): Feed {
        const feed = this.data.feeds.find((candidate) => candidate.id === id);
        if (!feed) {
            throw new Error("The demo feed no longer exists.");
        }
        return feed;
    }

    private requireFolder(id: number): Folder {
        const folder = this.data.folders.find(
            (candidate) => candidate.id === id,
        );
        if (!folder) {
            throw new Error("The demo folder no longer exists.");
        }
        return folder;
    }
}
