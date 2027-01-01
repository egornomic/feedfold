import type { FeedUpdateInput } from "../shared/api/inputs.js";
import {
    FEED_PREVIEW_ARTICLE_LIMIT,
    publishedFeedChoices,
    sampleEntries,
    webFeedPreview,
} from "../shared/feed-preview.js";
import { folderBranchIds, validFolderParent } from "../shared/folder-tree.js";
import type {
    Article,
    Feed,
    FeedDiscoveryResult,
    Folder,
    WebFeedAnalysis,
} from "../shared/types.js";
import { xTimeline } from "../shared/x.js";
import { youtubeFeedChannelId } from "../shared/youtube.js";
import type { demoArticles } from "./articles.js";
import {
    createDemoFeed,
    type DemoData,
    type DemoHandlers,
    idAfter,
} from "./data.js";
import type { demoRules } from "./rules.js";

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

function demoSelectionId(url: string) {
    return `demo-articles:${url}`;
}

function discoverDemoFeed(
    url: string,
    articles: Article[],
): FeedDiscoveryResult {
    const timeline = xTimeline(url);
    const entries = sampleEntries(articles);
    const empty = { totalArticles: 0, articles: [] };
    return {
        kind: "published",
        preview: {
            feedUrl: timeline?.feedUrl ?? url,
            title: titleFromUrl(url),
            siteUrl: timeline?.profileUrl ?? url,
            totalArticles: entries.length,
            articles: entries,
            ...(timeline && { xExtras: { replies: empty, retweets: empty } }),
            ...(youtubeFeedChannelId(url) && { shorts: empty }),
        },
    };
}

export function demoSubscriptions(
    data: DemoData,
    rules: ReturnType<typeof demoRules>,
    reader: ReturnType<typeof demoArticles>,
) {
    let nextFeedId = idAfter(data.feeds);
    let nextFolderId = idAfter(data.folders);

    function feedDetails(feed: Feed, visible: Article[], all: Article[]): Feed {
        const lastPostAt = all
            .map((article) => article.publishedAt ?? article.discoveredAt)
            .sort()
            .at(-1);
        return {
            ...feed,
            ...(feed.sourceKind === "web" && {
                webSelectionId: demoSelectionId(feed.feedUrl),
            }),
            unreadCount: visible.filter((article) => !article.isRead).length,
            totalCount: visible.length,
            lastPostAt: lastPostAt ?? null,
        };
    }

    function bootstrap() {
        const visibleArticles = reader.filteredArticles({ state: "all" });
        const byFeed = Map.groupBy(
            visibleArticles,
            (article) => article.feedId,
        );
        const allByFeed = Map.groupBy(
            data.articles,
            (article) => article.feedId,
        );
        const feeds = data.feeds.map((feed) =>
            feedDetails(
                feed,
                byFeed.get(feed.id) ?? [],
                allByFeed.get(feed.id) ?? [],
            ),
        );
        const folders = new Map(
            data.folders.map((folder) => [
                folder.id,
                { ...folder, unreadCount: 0 },
            ]),
        );
        const parent = (id: number | null) =>
            id === null ? undefined : folders.get(id);
        for (const feed of feeds) {
            let folder = parent(feed.folderId);
            while (folder) {
                folder.unreadCount += feed.unreadCount;
                folder = parent(folder.parentId);
            }
        }
        return {
            feeds,
            folders: [...folders.values()],
            settings: data.settings,
            aiSettings: data.aiSettings,
            counts: {
                unread: visibleArticles.filter((article) => !article.isRead)
                    .length,
                saved: data.articles.filter((article) => article.isSaved)
                    .length,
                all: visibleArticles.length,
            },
            capabilities: {
                manualRefresh: true,
            },
        };
    }

    function analyzeWebPage(url: string, feed?: Feed): WebFeedAnalysis {
        const candidateId = demoSelectionId(url);
        const savedSelectionMatched =
            !!feed && feed.lastErrorKind !== "selection_broken";
        const articles = feed
            ? data.articles.filter((article) => article.feedId === feed.id)
            : data.articles;
        return {
            pageUrl: url,
            title: feed?.title ?? titleFromUrl(url),
            snapshotId: null,
            candidates: [
                {
                    id: candidateId,
                    label: "Articles",
                    ...webFeedPreview(articles),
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
                },
            ],
            suggestedCandidateIds: [candidateId],
            selectedCandidateId: savedSelectionMatched ? candidateId : null,
            savedSelectionMatched,
        };
    }

    function getFeed(id: number): Feed {
        return feedDetails(
            requireFeed(id),
            reader.filteredArticles({ state: "all", feedId: id }),
            data.articles.filter((article) => article.feedId === id),
        );
    }

    function updateFeed(id: number, input: FeedUpdateInput): Feed {
        const feed = requireFeed(id);
        const next = { ...feed, ...input };
        const choices = publishedFeedChoices(
            next.feedUrl,
            next.feedUrl === feed.feedUrl ? next : input,
        );
        delete next.xPosts;
        delete next.includeShorts;
        if (next.sourceKind === "published") {
            Object.assign(next, choices);
        }
        data.feeds[data.feeds.indexOf(feed)] = next;
        const articles = data.articles.filter(
            (article) => article.feedId === id,
        );
        for (const article of articles) {
            article.feedTitle = next.title;
            article.folderId = next.folderId;
        }
        if (next.folderId !== feed.folderId) {
            rules.applyNewFolderRules(feed.folderId, next.folderId, articles);
        }
        return getFeed(id);
    }

    function deleteFeed(id: number): void {
        const index = data.feeds.findIndex((feed) => feed.id === id);
        if (index < 0) {
            throw new Error("The demo feed no longer exists.");
        }
        data.feeds.splice(index, 1);
        data.articles = data.articles.filter(
            (article) => article.feedId !== id || article.isSaved,
        );
        for (const article of data.articles) {
            if (article.feedId === id) {
                article.feedId = null;
                article.folderId = null;
            }
        }
        data.rules = data.rules.filter((rule) => rule.feedId !== id);
    }

    function exportOpml(): string {
        const xml = document.implementation.createDocument(null, "opml");
        const root = xml.documentElement;
        root.setAttribute("version", "2.0");
        const head = root.appendChild(xml.createElement("head"));
        head.appendChild(xml.createElement("title")).textContent =
            "feedfold demo";
        const body = root.appendChild(xml.createElement("body"));
        for (const feed of data.feeds) {
            const outline = body.appendChild(xml.createElement("outline"));
            outline.setAttribute("text", feed.title);
            outline.setAttribute("title", feed.title);
            outline.setAttribute("type", "rss");
            outline.setAttribute("xmlUrl", feed.feedUrl);
        }
        return new XMLSerializer().serializeToString(xml);
    }

    function requireFeed(id: number): Feed {
        const feed = data.feeds.find((candidate) => candidate.id === id);
        if (!feed) {
            throw new Error("The demo feed no longer exists.");
        }
        return feed;
    }

    function requireFolder(id: number): Folder {
        const folder = data.folders.find((candidate) => candidate.id === id);
        if (!folder) {
            throw new Error("The demo folder no longer exists.");
        }
        return folder;
    }

    const handlers = {
        bootstrap,
        refresh: ({ feedIds }) => {
            const active = data.feeds.filter(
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
        discoverFeed: ({ url }) => discoverDemoFeed(url, data.articles),
        analyzeWebPage: ({ url }) => analyzeWebPage(url),
        createFeed: (input) => {
            const now = new Date().toISOString();
            const title =
                input.title?.trim() ||
                titleFromUrl(input.siteUrl ?? input.feedUrl);
            const feed = createDemoFeed({
                id: nextFeedId++,
                title,
                folderId: input.folderId ?? null,
                feedUrl: input.feedUrl,
                siteUrl: input.siteUrl ?? null,
                sourceKind: input.sourceKind,
                lastMatchCount:
                    input.sourceKind === "web"
                        ? FEED_PREVIEW_ARTICLE_LIMIT
                        : null,
                createdAt: now,
                pollIntervalMinutes: data.settings.pollIntervalMinutes,
                paused: input.sourceKind === "published" && !!input.paused,
                ...(input.sourceKind === "published" && {
                    ...publishedFeedChoices(input.feedUrl, input),
                }),
            });
            data.feeds.push(feed);
            return getFeed(feed.id);
        },
        feed: ({ id }) => getFeed(id),
        updateFeed: ({ id, input }) => updateFeed(id, input),
        deleteFeed: ({ id }) => deleteFeed(id),
        analyzeWebFeed: ({ id }) => {
            const feed = requireFeed(id);
            return analyzeWebPage(feed.feedUrl, feed);
        },
        updateWebFeedSelection: ({ id, input: { config } }) => {
            const feed = requireFeed(id);
            feed.feedUrl = config.pageUrl;
            feed.siteUrl = config.pageUrl;
            feed.lastAttemptAt = new Date().toISOString();
            feed.lastSuccessAt = feed.lastAttemptAt;
            feed.lastHttpStatus = 200;
            feed.lastErrorKind = null;
            feed.lastError = null;
            feed.lastMatchCount = data.articles.filter(
                (article) => article.feedId === id,
            ).length;
            return getFeed(id);
        },
        createFolder: (input) => {
            const parentId = input.parentId ?? null;
            if (parentId !== null) {
                requireFolder(parentId);
            }
            const siblings = data.folders.filter(
                (folder) => folder.parentId === parentId,
            );
            const folder: Folder = {
                id: nextFolderId++,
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
            data.folders.push(folder);
            return folder;
        },
        updateFolder: ({ id, input }) => {
            const folder = requireFolder(id);
            if (input.parentId !== undefined) {
                if (input.parentId !== null) {
                    requireFolder(input.parentId);
                }
                if (!validFolderParent(id, input.parentId, data.folders)) {
                    throw new Error("Choose a parent outside this folder.");
                }
            }
            const previousParentId = folder.parentId;
            Object.assign(folder, input);
            if (folder.parentId !== previousParentId) {
                const branch = folderBranchIds(id, data.folders);
                rules.applyNewFolderRules(
                    previousParentId,
                    folder.parentId,
                    data.articles.filter(
                        (article) =>
                            article.folderId !== null &&
                            branch.has(article.folderId),
                    ),
                );
            }
            return folder;
        },
        deleteFolder: ({ id }) => {
            const folder = requireFolder(id);
            data.folders.splice(data.folders.indexOf(folder), 1);
            data.rules = data.rules.filter((rule) => rule.folderId !== id);
            for (const child of data.folders) {
                if (child.parentId === id) {
                    child.parentId = null;
                }
            }
            for (const feed of data.feeds) {
                if (feed.folderId === id) {
                    updateFeed(feed.id, { folderId: null });
                }
            }
        },
        importOpml: () => {
            throw new Error("OPML import is unavailable in the demo.");
        },
        exportOpml,
    } satisfies Partial<DemoHandlers>;

    return handlers;
}
