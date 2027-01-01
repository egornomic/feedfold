import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createDemoData } from "../../src/demo/fixtures.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import type { ParsedFeed } from "../../src/server/features/feeds/publication.js";
import { INITIAL_ARTICLE_LIMIT } from "../../src/shared/feed-preview.js";
import type { Feed } from "../../src/shared/types.js";

// A full page plus a continuation, with older items for bulk read and search.
function observations(): ParsedFeed {
    const siteUrl = "https://example.com/observatory";
    const now = Date.now();
    // Start with weekly reports. The next refresh adds hourly observations
    // inside the delivery window and leaves the newest demo stories on top.
    const agesInHours = [
        ...Array.from(
            { length: 240 - INITIAL_ARTICLE_LIMIT },
            (_, hour) => 48 + hour,
        ),
        ...Array.from(
            { length: INITIAL_ARTICLE_LIMIT },
            (_, week) => (week + 2) * 7 * 24,
        ),
    ];
    const skies = [
        "Clear skies",
        "High clouds",
        "Haze",
        "Light rain",
        "Overcast",
    ];
    return {
        title: "Observatory log",
        siteUrl,
        articles: agesInHours.map((hours, index) => {
            const publishedAt = new Date(now - hours * 3_600_000).toISOString();
            const time = publishedAt.slice(0, 16).replace("T", " ");
            const summary = `Visibility was ${2 + ((index * 7) % 29)} km.`;
            return {
                externalId: String(index),
                title: `${skies[index % skies.length]} on ${time} UTC`,
                url: `${siteUrl}/${index}`,
                author: index % 2 ? "Mei Chen" : "Léa Martin",
                publishedAt,
                summary,
                imageUrl: null,
                feedContentHtml: `<p>${summary}</p>`,
            };
        }),
    };
}

async function populate(temporaryPath: string) {
    const database = new AppDatabase(temporaryPath);
    try {
        const auth = new AuthService(database.auth, database.requestLimits);
        const session = await auth.register("demo", "demo");
        if (!session) {
            throw new Error("Could not create the development account");
        }
        const userId = session.user.id;
        const demo = createDemoData(
            new Date(),
            (file) => `data:image/webp;base64,${readFileSync(file, "base64")}`,
        );
        database.connection.transaction(() => {
            const { customPrompts, ...settings } = demo.settings;
            database.settings.updateSettings(userId, {
                ...settings,
                customPromptChanges: customPrompts.map((add) => ({ add })),
            });
            const folders = new Map<number, number>();
            function storedFolderId(id: number | null): number | null {
                return id === null ? null : (folders.get(id) ?? null);
            }
            function seedFolders(parentId: number | null): void {
                for (const folder of demo.folders.filter(
                    (folder) => folder.parentId === parentId,
                )) {
                    const created = database.folders.createFolder(userId, {
                        name: folder.name,
                        parentId: storedFolderId(parentId),
                        position: folder.position,
                        sortDirection: folder.sortDirection,
                    });
                    folders.set(folder.id, created.id);
                    seedFolders(folder.id);
                }
            }
            seedFolders(null);
            const feeds = new Map<number, number>();
            const findArticle = database.connection
                .prepare<[number, string], number>(
                    "SELECT id FROM articles WHERE source_id = ? AND external_id = ?",
                )
                .pluck();
            function publish(feedId: number, parsed: ParsedFeed) {
                database.ingestion.completeRefresh(
                    database.sources.sourceIdForFeed(feedId),
                    {
                        httpStatus: 200,
                        etag: null,
                        parsed,
                    },
                );
            }
            for (const source of demo.feeds) {
                const { title, siteUrl, feedUrl } = source;
                const folderId = storedFolderId(source.folderId);
                const articles = demo.articles.filter(
                    (article) => article.feedId === source.id,
                );
                const parsed = {
                    title,
                    siteUrl,
                    articles: articles.map((article) => ({
                        ...article,
                        externalId: String(article.id),
                    })),
                };
                let feed: Feed;
                if (source.sourceKind === "web") {
                    assert(siteUrl);
                    feed = database.feeds.createWebFeed(userId, {
                        httpStatus: 200,
                        title,
                        folderId,
                        parsed,
                        config: {
                            pageUrl: siteUrl,
                            selectors: {
                                item: "article",
                                title: "h2",
                                link: "a",
                                date: "time",
                                author: null,
                                summary: "p",
                                image: null,
                            },
                        },
                    });
                } else {
                    feed = database.feeds.createFeed(userId, {
                        title,
                        siteUrl,
                        feedUrl,
                        folderId,
                    });
                    publish(feed.id, parsed);
                }
                feeds.set(source.id, feed.id);
                const sourceId = database.sources.sourceIdForFeed(feed.id);
                for (const article of articles) {
                    const id = findArticle.get(sourceId, String(article.id));
                    assert(id);
                    database.articles.updateArticleState(userId, id, {
                        isRead: article.isRead,
                        isSaved: article.isSaved,
                    });
                    if (article.contentHtml) {
                        database.extractions.requestExtraction(userId, id);
                        const job = database.extractions.claimExtraction(id);
                        assert(job);
                        database.extractions.completeExtraction(job, {
                            contentHtml: article.contentHtml,
                            contentSource: "article",
                            status: "complete",
                            imageUrl: article.imageUrl,
                            error: null,
                        });
                    }
                }
                database.feeds.updateFeed(userId, feed.id, { paused: true });
            }
            for (const rule of demo.rules) {
                database.rules.createRule(userId, {
                    ...rule,
                    feedId:
                        rule.feedId === null
                            ? null
                            : (feeds.get(rule.feedId) ?? null),
                    folderId: storedFolderId(rule.folderId),
                });
            }
            const archive = observations();
            const log = database.feeds.createFeed(userId, {
                title: archive.title,
                siteUrl: archive.siteUrl,
                feedUrl: `${archive.siteUrl}/feed.xml`,
            });
            publish(log.id, {
                ...archive,
                articles: archive.articles.slice(-INITIAL_ARTICLE_LIMIT),
            });
            publish(log.id, archive);
            database.feeds.updateFeed(userId, log.id, { paused: true });
        })();
        auth.sessions.end(session.token);
    } finally {
        database.close();
    }
}

async function seed(path: string) {
    if (existsSync(path)) {
        return;
    }
    mkdirSync(dirname(path), { recursive: true });
    const temporaryPath = `${path}.${process.pid}.tmp`;
    try {
        await populate(temporaryPath);
        // Another startup may already have published a library and accepted edits.
        try {
            linkSync(temporaryPath, path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") {
                return;
            }
            throw error;
        }
    } finally {
        rmSync(temporaryPath, { force: true });
    }
    console.log("Created the local demo reader with paused sample feeds.");
}

await seed(process.argv[2] ?? resolve(".codex/runtime/feedfold.db"));
