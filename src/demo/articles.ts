import { ApiError } from "../client/api/api-contract.js";
import type { ArticleAiSummary } from "../shared/ai.js";
import type { ArticlePageRequest, ArticleQuery } from "../shared/api/inputs.js";
import type { ApiInput, ApiOutput } from "../shared/api/operations.js";
import {
    articleSearchColumns,
    articleTextMatcher,
} from "../shared/article-search.js";
import { folderBranchIds } from "../shared/folder-tree.js";
import {
    averagePostingGap,
    recentPostTimes,
} from "../shared/posting-frequency.js";
import {
    articleOrdering,
    type ReadingOrder,
    type StoryHeadline,
    savedStream,
} from "../shared/reading/ordering.js";
import { ArticleSnapshots } from "../shared/reading/pages.js";
import {
    articleMatchesState,
    MARK_READ_COUNT_CHANGED,
    markReadCutoff,
    type OlderArticleQuery,
} from "../shared/reading/query.js";
import type { Article, ArticlePage } from "../shared/types.js";

import type { DemoData, DemoHandlers } from "./data.js";
import {
    DEMO_CLIPPING_PROMPT_ID,
    DEMO_RELEASE_ARTICLE_ID,
} from "./fixtures.js";
import { type demoRules, searchableArticle } from "./rules.js";

export function demoArticles(
    data: DemoData,
    now: Date,
    rules: ReturnType<typeof demoRules>,
) {
    const snapshots = new ArticleSnapshots();
    const savedAt = new Map<number, number>();
    const recentReads = new Set<number>();
    let saveSequence = 0;
    for (const article of data.articles) {
        if (article.isSaved) {
            savedAt.set(article.id, ++saveSequence);
        }
    }

    function articles(request: ArticlePageRequest): ArticlePage {
        const {
            entries,
            query: _query,
            ...page
        } = snapshots.page(1, request, readingOrder, (query, ids) =>
            filteredArticles(query, new Set(ids)),
        );
        const { withHiddenRules } = rules.visibility();
        return {
            articles: entries.map((article) => ({
                ...withHiddenRules(article),
                feedContentHtml: null,
                contentHtml: null,
                aiSummary: null,
            })),
            ...page,
        };
    }

    function readingOrder(query: ArticleQuery): ReadingOrder {
        const articles = filteredArticles(query);
        const saved = query.state === "saved";
        const { orderFeed, direction } = articleOrdering(
            data.settings,
            data.folders,
            query,
        );
        const byFeed = Map.groupBy(data.articles, (article) => article.feedId);
        const streams = new Map(
            data.feeds.map((feed) => [
                feed.id,
                orderFeed(feed, () => {
                    const dates = (byFeed.get(feed.id) ?? []).map(
                        (article) =>
                            article.publishedAt ?? article.discoveredAt,
                    );
                    return averagePostingGap(
                        recentPostTimes(dates, now.toISOString()),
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
                sortAt: saved ? (savedAt.get(article.id) ?? 0) : published,
            };
        });
        const byId = new Map(articles.map((article) => [article.id, article]));
        const headline = (article: Article): StoryHeadline => ({
            id: article.id,
            title: article.title,
            url: article.url,
            sourceId: article.feedId ?? 0,
            time: Date.parse(article.publishedAt ?? article.discoveredAt),
            hasMedia: !!article.media,
        });
        return {
            entries,
            direction,
            groupRelatedArticles: data.settings.groupRelatedArticles,
            loadHeadlines: (ids) => {
                const incoming = new Map<number, StoryHeadline>();
                for (const id of ids) {
                    const article = byId.get(id);
                    if (article) {
                        incoming.set(id, headline(article));
                    }
                }
                return incoming;
            },
            recentReads: () => ({
                read: filteredArticles({ state: "read" }, recentReads).map(
                    headline,
                ),
                now: now.getTime(),
            }),
        };
    }

    function article(id: number): Article {
        return rules.visibility().withHiddenRules(requireArticle(id));
    }

    function updateArticleState(
        id: number,
        state: { isRead?: boolean; isSaved?: boolean },
    ): Article {
        const article = requireArticle(id);
        if (state.isRead !== undefined && state.isRead !== article.isRead) {
            article.isRead = state.isRead;
            if (state.isRead) {
                recentReads.add(id);
            } else {
                recentReads.delete(id);
            }
        }
        if (state.isSaved !== undefined && state.isSaved !== article.isSaved) {
            if (state.isSaved) {
                savedAt.set(id, ++saveSequence);
            } else {
                savedAt.delete(id);
            }
            article.isSaved = state.isSaved;
        }
        if (article.feedId === null && !article.isSaved) {
            data.articles.splice(data.articles.indexOf(article), 1);
        }
        return rules.visibility().withHiddenRules(article);
    }

    function previewMarkRead({
        olderThanDays,
        ...filters
    }: ApiInput<"previewMarkRead">): ApiOutput<"previewMarkRead"> {
        const olderThan = markReadCutoff(olderThanDays);
        return {
            count: olderUnreadArticles({ ...filters, olderThan }).length,
            olderThan,
        };
    }

    function markRead(request: ApiInput<"markRead">): { updated: number } {
        const articles =
            "articleIds" in request
                ? unreadArticlesById(request.articleIds)
                : olderUnreadArticles(request);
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
                recentReads.add(article.id);
            }
        }

        return { updated: articles.length };
    }

    function unreadArticlesById(articleIds: number[]): Article[] {
        const ids = new Set(articleIds);
        return data.articles.filter(
            (article) => !article.isRead && ids.has(article.id),
        );
    }

    function olderUnreadArticles(query: OlderArticleQuery): Article[] {
        const cutoff = Date.parse(query.olderThan);
        return filteredArticles(query).filter(
            (article) =>
                !article.isRead &&
                Date.parse(article.publishedAt ?? article.discoveredAt) <
                    cutoff,
        );
    }

    function filteredArticles(
        query: ArticleQuery,
        ids?: ReadonlySet<number>,
    ): Article[] {
        const { hiddenRuleIds } = rules.visibility();
        const folderIds =
            query.folderId === undefined
                ? null
                : folderBranchIds(query.folderId, data.folders);
        const contains = query.search ? articleTextMatcher(query.search) : null;
        const { state, feedId, anchorId } = query;
        function inScope(article: Article) {
            if (ids && !ids.has(article.id)) {
                return false;
            }
            if (feedId !== undefined && article.feedId !== feedId) {
                return false;
            }
            if (
                folderIds &&
                (article.folderId === null || !folderIds.has(article.folderId))
            ) {
                return false;
            }
            return state === "saved" || article.feedId !== null;
        }
        function visible(article: Article) {
            if (state === "saved") {
                return article.isSaved;
            }
            const hidden = hiddenRuleIds(article).length > 0;
            return state === "hidden"
                ? hidden
                : !hidden && articleMatchesState(article, state);
        }
        return data.articles.filter((article) => {
            if (!inScope(article)) {
                return false;
            }
            if (article.id === anchorId && state !== "hidden") {
                return true;
            }
            if (!visible(article)) {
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

    function requireArticle(id: number): Article {
        const article = data.articles.find((candidate) => candidate.id === id);
        if (!article) {
            throw new ApiError("The demo article no longer exists.", 404);
        }
        return article;
    }

    const handlers = {
        articles: (query) =>
            articles(
                "cursor" in query
                    ? query
                    : { ...query, state: query.state ?? "unread" },
            ),
        article: ({ id }) => article(id),
        loadFullContent: ({ id }) => article(id),
        telegramArticleMedia: () => ({ items: [] }),
        xArticleMedia: () => ({
            sourceUrl: "",
            posterUrl: null,
            aspectRatio: null,
        }),
        summarizeArticle: ({ id, promptId }) => {
            const article = requireArticle(id);
            const text =
                promptId === DEMO_CLIPPING_PROMPT_ID
                    ? `> ${article.summary}\n\n— *${article.feedTitle}*`
                    : (data.samples.get(id)?.digest ?? article.summary);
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
            return summary;
        },
        translateArticle: ({ id, sourceKind }) => {
            const article = requireArticle(id);
            const language = data.settings.translationLanguage;
            const sample = data.samples.get(id);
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
        updateArticleState: ({ id, state }) => updateArticleState(id, state),
        previewMarkRead,
        markRead,
    } satisfies Partial<DemoHandlers>;

    return { filteredArticles, handlers };
}
