import type { AppDatabase } from "../../src/server/database.js";
import type { ParsedArticle, ParsedFeed } from "../../src/server/features/feeds/publication.js";
import type { Article, Feed, Folder } from "../../src/shared/types.js";

export function folder(id: number, name: string, parentId: number | null = null): Folder {
  return {
    id,
    name,
    parentId,
    position: id,
    ordering: null,
    sortDirection: "newest",
    unreadCount: 1,
  };
}

export function feed(id: number, overrides: Partial<Feed> = {}): Feed {
  return {
    id,
    title: `Feed ${id}`,
    feedUrl: `https://example.com/${id}.xml`,
    siteUrl: "https://example.com",
    folderId: null,
    sourceKind: "published",
    lastError: null,
    lastErrorKind: null,
    deliveryError: null,
    sortDirection: null,
    lastMatchCount: null,
    lastHttpStatus: 200,
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextPollAt: null,
    refreshing: false,
    paused: false,
    pollIntervalMinutes: 30,
    lastPostAt: null,
    createdAt: "2026-07-27T12:00:00.000Z",
    unreadCount: 1,
    totalCount: 1,
    ...overrides,
  };
}

export function readerArticle(overrides: Partial<Article> = {}): Article {
  return {
    contentRevision: 1,
    id: 100,
    feedId: 11,
    feedTitle: "Interfaces",
    feedSourceKind: "published",
    folderId: 2,
    title: "A useful article",
    url: "https://example.test/article",
    author: null,
    publishedAt: null,
    discoveredAt: "2026-07-28T12:00:00.000Z",
    summary: "",
    imageUrl: null,
    media: null,
    feedContentHtml: null,
    contentHtml: null,
    contentSource: null,
    extractionStatus: "feed",
    extractionError: null,
    aiSummary: null,
    isRead: false,
    isSaved: false,
    ...overrides,
  };
}

export async function subscribeToFeed(
  database: AppDatabase,
  feedUrl: string,
  edition: ParsedFeed,
  folderId: number | null = null,
) {
  await database.feeds.previewSubscription(1, feedUrl, async () => ({
    ...edition,
    httpStatus: 200,
    etag: null,
  }));
  return database.feeds.createFeed(1, { feedUrl, folderId });
}

export function journalEdition(description = "Morning news") {
  return `<rss version="2.0"><channel><title>News</title>
  <link>https://journal.test/</link><description>News</description>
  <item><guid>new</guid><title>Overnight progress</title>
  <link>https://journal.test/new</link><description>${description}</description></item></channel></rss>`;
}

export async function addJournal(
  database: AppDatabase,
  origin: string,
  folderId: number | null = null,
) {
  const feedUrl = `${origin}/feed`;
  return subscribeToFeed(
    database,
    feedUrl,
    {
      title: "News",
      siteUrl: origin,
      articles: ["spring", "summer", "autumn"].map((name) => ({
        externalId: name,
        title: name,
        url: `${origin}/${name}`,
        author: null,
        publishedAt: null,
        summary: "",
        imageUrl: null,
        feedContentHtml: `<p>Journal report for ${name}.</p>`,
      })),
    },
    folderId,
  );
}

export function createReaderFeed(database: AppDatabase, title: string, feedUrl: string) {
  const feed = database.feeds.createFeed(1, { title, feedUrl });
  // This reader subscribed before the September 2026 stories arrived.
  database.connection
    .prepare("UPDATE feeds SET initialized_at = '2026-09-01T00:00:00.000Z' WHERE id = ?")
    .run(feed.id);
  return feed;
}

export function backlogArticles(
  title: string,
  items: number | Partial<ParsedArticle>[],
  assetOrigin?: string,
) {
  const origin = assetOrigin && new URL(assetOrigin).origin;
  const media = origin
    ? `<img src="${origin}/delayed-image.svg" alt="Delayed landscape"><video src="${origin}/test-media/article-video.mp4" controls loop></video>`
    : "";
  const length = typeof items === "number" ? items : items.length;
  return Array.from({ length }, (_, index) => ({
    externalId: `article-${index}`,
    title: `${title} ${String(index).padStart(4, "0")}`,
    url: `https://example.test/${encodeURIComponent(title)}/${index}`,
    author: "Backlog author",
    publishedAt: new Date(Date.UTC(2026, 8, 22, 12, 0, -index)).toISOString(),
    summary: `Summary ${index}. ${"A variable length description. ".repeat((index % 5) + 1)}`,
    imageUrl: null,
    feedContentHtml: `${index === 0 ? media : ""}<p>Introduction ${index}.</p>${"<p>Reading continuity matters when articles have different heights and content arrives while reading.</p>".repeat((index % 12) + 1)}<p>bodyneedle${index} searchable text.</p>`,
    ...(typeof items === "number" ? undefined : items[index]),
  }));
}

export function seedReaderBacklog(
  database: AppDatabase,
  title = "Virtualization backlog",
  items: number | Partial<ParsedArticle>[] = 1200,
  assetOrigin?: string,
) {
  const feed = createReaderFeed(
    database,
    title,
    `https://example.test/${encodeURIComponent(title)}.xml`,
  );
  const sourceId = database.sources.sourceIdForFeed(feed.id);
  function publish(articles: ParsedArticle[]) {
    database.ingestion.completeRefresh(sourceId, {
      httpStatus: 200,
      etag: null,
      parsed: { title: feed.title, siteUrl: null, articles },
    });
  }
  const articles = backlogArticles(title, items, assetOrigin);
  publish(articles);
  database.feeds.updateFeed(1, feed.id, { paused: true });

  function deliver(updates: ParsedArticle[]) {
    database.feeds.updateFeed(1, feed.id, { paused: false });
    publish(updates);
    database.feeds.updateFeed(1, feed.id, { paused: true });
  }
  return { feed, articles, sourceId, publish, deliver };
}

export function seedCommitGroups(database: AppDatabase, sizes: number[]) {
  const commits = sizes.flatMap((length, project) =>
    Array.from({ length }, (_, index) => ({
      url: `https://github.com/example/project-${project}/commit/${index}`,
    })),
  );
  return seedReaderBacklog(database, "Changes", commits).feed;
}
