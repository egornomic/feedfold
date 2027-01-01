import { afterEach, assert, describe, expect, it } from "vitest";
import { DesktopApi } from "../../src/desktop/api.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import {
  parseXPostMedia,
  XMediaService,
  xSyndicationToken,
} from "../../src/server/features/feeds/x/media.js";
import { PublisherClient } from "../../src/server/network/publisher.js";
import type { PostMedia } from "../../src/shared/types.js";
import { createTestApp } from "../helpers/app.js";
import { desktopReader } from "../helpers/desktop.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { fetchFrom, serve } from "../helpers/publisher.js";

const cleanups: Array<() => Promise<void> | void> = [];
const VIDEO_POST_ID = "2086315104472383847";
const OUTER_POST_ID = "2086315619226681697";
const VIDEO_URL = "https://video.twimg.com/amplify_video/fixture/vid/544x960/video.mp4";
const POSTER_URL = "https://pbs.twimg.com/amplify_video_thumb/fixture/poster.jpg";
const PAYLOAD = {
  mediaDetails: [
    {
      type: "video",
      media_url_https: POSTER_URL,
      video_info: {
        aspect_ratio: [17, 30],
        variants: [
          { content_type: "application/x-mpegURL", url: "https://video.twimg.com/stream.m3u8" },
          { content_type: "video/mp4", bitrate: 256_000, url: "https://video.twimg.com/low.mp4" },
          { content_type: "video/mp4", bitrate: 2_176_000, url: VIDEO_URL },
        ],
      },
    },
  ],
};

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("X article media", () => {
  it("parses the highest-quality trusted MP4 and its dimensions", () => {
    expect(xSyndicationToken(VIDEO_POST_ID)).toBe("522coghmok");
    expect(parseXPostMedia(PAYLOAD)).toEqual({
      sourceUrl: VIDEO_URL,
      posterUrl: POSTER_URL,
      aspectRatio: 17 / 30,
    });
  });

  it("rejects media URLs returned from untrusted hosts", () => {
    const payload = structuredClone(PAYLOAD);
    assert.isDefined(payload.mediaDetails[0]);
    payload.mediaDetails[0].video_info.variants = [
      { content_type: "video/mp4", bitrate: 10, url: "https://example.test/video.mp4" },
    ];
    expect(() => parseXPostMedia(payload)).toThrow("playable MP4");
  });

  it("aborts an X video body that stalls past the media timeout", async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "video/mp4" });
      response.write(Buffer.from([0]));
    });
    const service = new XMediaService(new PublisherClient(fetch), 400);
    const { response, cancel } = await service.videoResponse(url, "bytes=0-");
    try {
      const reader = response.body?.getReader();
      assert.isDefined(reader);
      expect((await reader.read()).done).toBe(false);
      await expect(reader.read()).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      cancel();
    }
  });

  it("keeps an active X video body open beyond one media timeout", async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { "Content-Type": "video/mp4" });
      let sent = 0;
      response.write(Buffer.from([sent]));
      const timer = setInterval(() => {
        response.write(Buffer.from([++sent]));
        if (sent === 6) response.end();
      }, 100);
      response.on("close", () => clearInterval(timer));
    });
    const service = new XMediaService(new PublisherClient(fetch), 400);
    const { response, cancel } = await service.videoResponse(url);
    try {
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(
        new Uint8Array([0, 1, 2, 3, 4, 5, 6]),
      );
    } finally {
      cancel();
    }
  });

  it("resolves a quoted video for an owned article and exposes authenticated URLs", async () => {
    const database = new AppDatabase(":memory:");
    const authService = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const reader = await authService.register("reader", "reader-password");
    const otherReader = await authService.register("other", "reader-password");
    if (!reader || !otherReader) throw new Error("Expected test accounts");

    const feed = database.feeds.createFeed(reader.user.id, {
      feedUrl: "https://x.com/marclou/rss",
      title: "Marc Lou / @marclou",
    });
    completeFeedRefresh(database, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: feed.title,
        siteUrl: "https://x.com/marclou",
        articles: [
          {
            externalId: OUTER_POST_ID,
            title: "A post quoting native video",
            url: `https://x.com/marclou/status/${OUTER_POST_ID}#m`,
            author: "Marc Lou",
            publishedAt: "2026-08-09T10:00:00.000Z",
            summary: "A post with video.",
            imageUrl: POSTER_URL,
            feedContentHtml: `<p>Post text.</p><a href="https://x.com/marclou/status/${VIDEO_POST_ID}#m"><br>Video<br><img src="https://pbs.twimg.com/amplify_video_thumb/fixture.jpg"></a>`,
          },
        ],
      },
    });
    const article = database.articles.listArticlePage(reader.user.id, { state: "all" }).articles[0];
    if (!article) throw new Error("Expected a stored article");

    let lookups = 0;
    const origin = await serve((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (url.pathname === "/tweet-result" && url.searchParams.get("id") === VIDEO_POST_ID) {
        lookups++;
        if (lookups === 1) return response.writeHead(503).end();
        return response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(PAYLOAD));
      }
      if (url.pathname === new URL(VIDEO_URL).pathname) {
        if (request.headers.range === "bytes=300-400") {
          return response.writeHead(416, { "Content-Range": "bytes */200" }).end();
        }
        if (request.headers.range === "bytes=0-1") {
          return response
            .writeHead(206, {
              "Accept-Ranges": "bytes",
              "Content-Length": "2",
              "Content-Range": "bytes 0-1/200",
              "Content-Type": "video/mp4",
            })
            .end(Buffer.from([0, 1]));
        }
      }
      return response.writeHead(404).end();
    });
    const { app, close, services } = await createTestApp(database, authService, {
      fetchSource: fetchFrom(origin),
    });
    cleanups.push(() => database.close(), close);
    const cookie = `feedfold_session=${reader.token}`;
    const request = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });

    const mediaUrl = `/api/articles/${article.id}/x-media/${VIDEO_POST_ID}`;
    expect((await request(mediaUrl)).statusCode).toBe(502);
    const [metadata, poster] = await Promise.all([
      request(mediaUrl),
      request(`${mediaUrl}/poster`),
    ]);
    expect(poster.headers.location).toBe(POSTER_URL);

    expect(metadata.statusCode).toBe(200);
    expect(metadata.json<PostMedia>()).toEqual({
      sourceUrl: `/api/articles/${article.id}/x-media/${VIDEO_POST_ID}/source`,
      posterUrl: `/api/articles/${article.id}/x-media/${VIDEO_POST_ID}/poster`,
      aspectRatio: 17 / 30,
    });
    const desktop = desktopReader(new DesktopApi(services));
    expect(await desktop.xArticleMedia(article.id, VIDEO_POST_ID)).toEqual({
      sourceUrl: VIDEO_URL,
      posterUrl: POSTER_URL,
      aspectRatio: 17 / 30,
    });
    const source = await app.inject({
      method: "GET",
      url: `/api/articles/${article.id}/x-media/${VIDEO_POST_ID}/source`,
      headers: { cookie, range: "bytes=0-1" },
    });
    expect(source.statusCode).toBe(206);
    expect(source.headers).toMatchObject({
      "accept-ranges": "bytes",
      "content-length": "2",
      "content-range": "bytes 0-1/200",
      "content-type": "video/mp4",
    });
    expect(source.rawPayload).toEqual(Buffer.from([0, 1]));
    const unsatisfiable = await app.inject({
      method: "GET",
      url: `/api/articles/${article.id}/x-media/${VIDEO_POST_ID}/source`,
      headers: { cookie, range: "bytes=300-400" },
    });
    expect(unsatisfiable.statusCode).toBe(416);
    expect(unsatisfiable.headers["content-range"]).toBe("bytes */200");
    expect(lookups).toBe(2);

    expect((await request(`/api/articles/${article.id}/x-media/${OUTER_POST_ID}`)).statusCode).toBe(
      404,
    );

    const hidden = await app.inject({
      method: "GET",
      url: `/api/articles/${article.id}/x-media/${VIDEO_POST_ID}`,
      headers: { cookie: `feedfold_session=${otherReader.token}` },
    });
    expect(hidden.statusCode).toBe(404);
  });
});
