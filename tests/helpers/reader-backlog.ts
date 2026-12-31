import type { AppDatabase } from "../../src/server/database.js";
import type { ParsedArticle } from "../../src/server/features/shared.js";

export function createReaderFeed(database: AppDatabase, title: string, feedUrl: string) {
  const feed = database.feeds.createFeed(1, { title, feedUrl });
  // This reader subscribed before the September 2026 stories arrived.
  database.connection
    .prepare("UPDATE feeds SET initialized_at = '2026-09-01T00:00:00.000Z' WHERE id = ?")
    .run(feed.id);
  return feed;
}

export function seedReaderBacklog(
  database: AppDatabase,
  title = "Virtualization backlog",
  items: number | Partial<ParsedArticle>[] = 1200,
  assetOrigin = "https://example.test",
) {
  const feed = createReaderFeed(
    database,
    title,
    `https://example.test/${encodeURIComponent(title)}.xml`,
  );
  const refresh = { httpStatus: 200, etag: null };
  const sourceId = database.feeds.sourceIdForFeed(feed.id);
  const length = typeof items === "number" ? items : items.length;
  const articles = Array.from({ length }, (_, index) => ({
    externalId: `article-${index}`,
    title: `${title} ${String(index).padStart(4, "0")}`,
    url: `https://example.test/${encodeURIComponent(title)}/${index}`,
    author: "Backlog author",
    publishedAt: new Date(Date.UTC(2026, 8, 22, 12, 0, -index)).toISOString(),
    summary: `Summary ${index}. ${"A variable length description. ".repeat((index % 5) + 1)}`,
    imageUrl: null,
    feedContentHtml: `${index === 0 ? `<img src="${assetOrigin}/delayed-image.svg" alt="Delayed landscape"><video src="${assetOrigin}/test-media/article-video.mp4" controls loop></video>` : ""}<p>Introduction ${index}.</p>${"<p>Reading continuity matters when articles have different heights and content arrives while reading.</p>".repeat((index % 12) + 1)}<p>bodyneedle${index} searchable text.</p>`,
    ...(typeof items === "number" ? undefined : items[index]),
  }));
  database.feeds.completeSourceRefresh(sourceId, {
    ...refresh,
    parsed: { title, siteUrl: null, articles },
  });
  database.feeds.updateFeed(1, feed.id, { paused: true });
  return { feed, articles, sourceId, refresh };
}

export function seedCommitGroups(database: AppDatabase, sizes: number[]) {
  const commits = sizes.flatMap((length, project) =>
    Array.from({ length }, (_, index) => ({
      url: `https://github.com/example/project-${project}/commit/${index}`,
    })),
  );
  return seedReaderBacklog(database, "Changes", commits).feed;
}
