import type { AppDatabase } from "../../src/server/database.js";
import { discoverFeed } from "../../src/server/features/feeds/discovery.js";
import type { FeedService } from "../../src/server/features/feeds/service.js";
import { PublisherClient } from "../../src/server/network/publisher.js";
import { youtubeMediaFromUrl } from "../../src/shared/youtube.js";

export async function previewFeed(feeds: FeedService, userId: number, address: string) {
  const result = await discoverFeed(address, 2_000, new PublisherClient(fetch), (url, load) =>
    feeds.previewSubscription(userId, url, load),
  );
  if (result.kind !== "published") throw new Error("Missing published feed preview");
  return result.preview;
}

export function refreshYouTube(
  database: AppDatabase,
  feed: { id: number; title: string },
  ...paths: string[]
) {
  const newest = Date.now();
  const articles = paths.map((path, index) => {
    const url = `https://www.youtube.com/${path}`;
    return {
      externalId: path,
      title: path.split(/[=/]/).at(-1) ?? path,
      url,
      author: null,
      publishedAt: new Date(newest - index * 60_000).toISOString(),
      summary: "",
      imageUrl: null,
      feedContentHtml: null,
      media: youtubeMediaFromUrl(url),
    };
  });
  return completeFeedRefresh(database, feed.id, {
    httpStatus: 200,
    etag: null,
    parsed: { title: feed.title, siteUrl: null, articles },
  });
}

export function completeFeedRefresh(
  database: AppDatabase,
  feedId: number,
  input: Parameters<AppDatabase["ingestion"]["completeRefresh"]>[1],
): boolean {
  return (
    database.ingestion.completeRefresh(database.sources.sourceIdForFeed(feedId), input) !== null
  );
}

export function failFeedRefresh(
  database: AppDatabase,
  feedId: number,
  input: Parameters<AppDatabase["sources"]["markFeedFailure"]>[1],
): void {
  database.sources.markFeedFailure(database.sources.sourceIdForFeed(feedId), input);
}
