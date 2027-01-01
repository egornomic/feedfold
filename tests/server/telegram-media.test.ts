import { afterEach, describe, expect, it } from "vitest";
import { DesktopApi } from "../../src/desktop/api.js";
import { AppDatabase } from "../../src/server/database.js";
import { AuthService } from "../../src/server/features/auth/service.js";
import { serverPolicy } from "../../src/server/service-policy.js";
import type { TelegramArticleMedia } from "../../src/shared/telegram.js";
import { createTestApp } from "../helpers/app.js";
import { desktopReader } from "../helpers/desktop.js";
import { completeFeedRefresh } from "../helpers/feeds.js";
import { fetchFrom, serve } from "../helpers/publisher.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const EMBED_HTML = `<!doctype html><html><body>
  <div class="tgme_widget_message" data-post="Example_Channel/42">
    <a class="tgme_widget_message_photo_wrap"
      style="background-image:url('https://cdn.example.test/photo-current.jpg')"></a>
    <a class="tgme_widget_message_video_player" data-ratio="0.5625">
      <i class="tgme_widget_message_video_thumb"
        style="background-image:url('https://cdn.example.test/poster-current.jpg')"></i>
      <video src="https://cdn.example.test/video-current.mp4?token=fresh"></video>
    </a>
  </div>
</body></html>`;

describe("Telegram article media", () => {
  it("resolves fresh media for an owned article and exposes stable authenticated URLs", async () => {
    const database = new AppDatabase(":memory:", 20, serverPolicy({ outboundRequestsPerDay: 1 }));
    const authService = new AuthService(database.auth, 20, { maxAccounts: 100 });
    const reader = await authService.register("reader", "reader-password");
    const otherReader = await authService.register("other", "reader-password");
    if (!reader || !otherReader) throw new Error("Expected test accounts");

    const feed = database.feeds.createFeed(reader.user.id, {
      feedUrl: "https://t.me/Example_Channel",
      title: "Example Channel",
    });
    completeFeedRefresh(database, feed.id, {
      httpStatus: 200,
      etag: null,
      parsed: {
        title: "Example Channel",
        siteUrl: "https://t.me/Example_Channel",
        articles: [
          {
            externalId: "Example_Channel/42",
            title: "",
            url: "https://t.me/Example_Channel/42",
            author: "Example Channel",
            publishedAt: "2026-07-29T12:00:00.000Z",
            summary: "A post with current media.",
            imageUrl: "https://cdn.example.test/photo-expired.jpg",
            feedContentHtml: "<p>A post with current media.</p>",
          },
        ],
      },
    });
    const article = database.articles.listArticlePage(reader.user.id, { state: "all" }).articles[0];
    if (!article) throw new Error("Expected a stored article");

    const origin = await serve((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (
        url.pathname.toLowerCase() !== "/example_channel/42" ||
        url.searchParams.get("embed") !== "1"
      ) {
        return response.writeHead(404).end();
      }
      return response.writeHead(200, { "Content-Type": "text/html" }).end(EMBED_HTML);
    });
    const { app, close, services } = await createTestApp(database, authService, {
      fetchSource: fetchFrom(origin),
    });
    cleanups.push(() => database.close(), close);
    const readerCookie = `feedfold_session=${reader.token}`;
    const request = (url: string) =>
      app.inject({ method: "GET", url, headers: { cookie: readerCookie } });

    const articleResponse = await request(`/api/articles/${article.id}`);
    expect(articleResponse.json()).toMatchObject({
      imageUrl: `/api/articles/${article.id}/telegram-media-preview`,
    });

    // The preview and the open article have one publisher request left between them.
    const [previewResponse, metadataResponse] = await Promise.all([
      request(`/api/articles/${article.id}/telegram-media-preview`),
      request(`/api/articles/${article.id}/telegram-media`),
    ]);
    expect(previewResponse.statusCode).toBe(302);
    expect(previewResponse.headers.location).toBe("https://cdn.example.test/photo-current.jpg");
    expect(metadataResponse.statusCode).toBe(200);
    expect(metadataResponse.json<TelegramArticleMedia>()).toEqual({
      items: [
        {
          kind: "image",
          sourceUrl: `/api/articles/${article.id}/telegram-media/0/source`,
          posterUrl: null,
          aspectRatio: null,
        },
        {
          kind: "video",
          sourceUrl: `/api/articles/${article.id}/telegram-media/1/source`,
          posterUrl: `/api/articles/${article.id}/telegram-media/1/poster`,
          aspectRatio: 0.5625,
        },
      ],
    });

    const desktop = desktopReader(new DesktopApi(services));
    expect(await desktop.telegramArticleMedia(article.id)).toEqual({
      items: [
        {
          kind: "image",
          sourceUrl: "https://cdn.example.test/photo-current.jpg",
          posterUrl: null,
          aspectRatio: null,
        },
        {
          kind: "video",
          sourceUrl: "https://cdn.example.test/video-current.mp4?token=fresh",
          posterUrl: "https://cdn.example.test/poster-current.jpg",
          aspectRatio: 0.5625,
        },
      ],
    });

    const videoResponse = await request(`/api/articles/${article.id}/telegram-media/1/source`);
    expect(videoResponse.statusCode).toBe(302);
    expect(videoResponse.headers.location).toBe(
      "https://cdn.example.test/video-current.mp4?token=fresh",
    );

    const posterResponse = await request(`/api/articles/${article.id}/telegram-media/1/poster`);
    expect(posterResponse.statusCode).toBe(302);
    expect(posterResponse.headers.location).toBe("https://cdn.example.test/poster-current.jpg");

    const hiddenFromOtherAccount = await app.inject({
      method: "GET",
      url: `/api/articles/${article.id}/telegram-media`,
      headers: { cookie: `feedfold_session=${otherReader.token}` },
    });
    expect(hiddenFromOtherAccount.statusCode).toBe(404);
  });
});
