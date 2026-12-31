import { youtubeMediaFromUrl } from "../../src/server/article-media.js";
import type { FeedService } from "../../src/server/features/feeds/service.js";

export function youtubeUploads(...paths: string[]) {
  const newest = Date.now();
  return paths.map((path, index) => {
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
