import { discoverFeed } from "../../src/server/features/feeds/discovery.js";
import type { FeedService } from "../../src/server/features/feeds/service.js";
import { youtubeMediaFromUrl } from "../../src/shared/youtube.js";

export async function previewFeed(feeds: FeedService, userId: number, address: string) {
  const result = await discoverFeed(address, 2_000, fetch, undefined, (url, load) =>
    feeds.previewSubscription(userId, url, load),
  );
  if (result.kind !== "published") throw new Error("Missing published feed preview");
  return result.preview;
}

export function refreshYouTube(
  feeds: FeedService,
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
  return completeFeedRefresh(feeds, feed.id, {
    httpStatus: 200,
    etag: null,
    parsed: { title: feed.title, siteUrl: null, articles },
  });
}

export function completeFeedRefresh(
  feeds: FeedService,
  feedId: number,
  input: Parameters<FeedService["completeSourceRefresh"]>[1],
): boolean {
  return feeds.completeSourceRefresh(feeds.sourceIdForFeed(feedId), input) !== null;
}

export function failFeedRefresh(
  feeds: FeedService,
  feedId: number,
  input: Parameters<FeedService["failSourceRefresh"]>[1],
): void {
  feeds.failSourceRefresh(feeds.sourceIdForFeed(feedId), input);
}
