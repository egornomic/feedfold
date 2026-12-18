import { describe, expect, it } from "vitest";
import { articleImageUrl } from "../../src/client/features/reader/article/article-image-url.js";
import { imageThumbnailUrl } from "../../src/server/article-image.js";

describe("thumbnail downloads", () => {
  it.each([
    [2300, 1380, "400"],
    [1200, 400, "720"],
    [941, 32, "original"],
    [300, 240, "308"],
  ])("selects a publisher-supplied size for a %i × %i image", (width, height, size) => {
    const src = "https://images.example/original";
    const srcset = [308, 400, 720, 1456].map((w) => `https://images.example/${w} ${w}w`).join(", ");
    expect(imageThumbnailUrl({ src, srcset, width: String(width), height: String(height) })).toBe(
      `https://images.example/${size}`,
    );
  });

  it.each([
    "https://photos.wordpress.com/wp-content/uploads/2026/02/photo.jpg",
    "https://assets.buttondown.email/images/photo.png?w=960&fit=max",
    "https://i.imgur.com/aa9kDXo.jpg",
    "https://miro.medium.com/max/2500/photo.png",
    "https://cdn-images-1.medium.com/max/975/photo.png",
    "https://ourworldindata.org/cdn-cgi/imagedelivery/account/photo/w=1024",
    "https://substackcdn.com/image/fetch/w_1456,c_limit/https%3A%2F%2Fexample.com%2Fphoto_2300x1380.png",
    "https://i3.ytimg.com/vi/short123/hqdefault.jpg",
    "https://example.com/max/2000/photo.jpg?w=2500&signature=abc%2Bdef",
    "https://i.imgur.com/aa9kDXom.jpg",
    "https://photos.wordpress.com/wp-content/uploads/2026/02/photo.jpg?w=240",
    "https://assets.buttondown.email/images/photo.png?w=200&fit=max",
    "https://miro.medium.com/max/320/photo.png",
    "https://ourworldindata.org/cdn-cgi/imagedelivery/account/photo/w=320",
    "https://i.ytimg.com/vi/pi0YVKWkqOM/hqdefault.jpg",
  ])("preserves the published URL when only one size exists at %s", (src) => {
    const thumbnail = imageThumbnailUrl({ src });
    expect(thumbnail && articleImageUrl(thumbnail)).toBe(src);
  });

  it("resolves an application preview from its API path", () => {
    const path = "/api/articles/1/telegram-media-preview";
    expect(articleImageUrl(path)).toBe(path);
  });
});
