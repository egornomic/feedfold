import { describe, expect, it } from "vitest";
import { firstSafeImageUrl } from "../../src/server/article-image.js";

describe("article thumbnails", () => {
  it("selects a wide enough image to preserve a tall crop on Retina displays", () => {
    expect(
      firstSafeImageUrl(
        '<img src="/full.jpg" width="1200" height="400" srcset="/small.jpg 480w, /medium.jpg 800w, /full.jpg 1200w">',
        "https://example.com/article",
      ),
    ).toBe("https://example.com/medium.jpg");
  });

  it("selects density variants and images supplied only through srcset", () => {
    expect(
      firstSafeImageUrl(
        '<img src="/full.jpg" srcset="/one.jpg 1x, /two.jpg 2x, /three.jpg 3x">',
        "https://example.com",
      ),
    ).toBe("https://example.com/two.jpg");
    expect(
      firstSafeImageUrl(
        '<img srcset="/small.jpg 200w, /medium.jpg 600w, /large.jpg 1200w">',
        "https://example.com",
      ),
    ).toBe("https://example.com/medium.jpg");
  });

  it("retains the original when the provided variants would lose thumbnail detail", () => {
    expect(
      firstSafeImageUrl(
        '<img src="/full.jpg" srcset="/tiny.jpg 160w, /small.jpg 240w">',
        "https://example.com",
      ),
    ).toBe("https://example.com/full.jpg");
  });

  it.each([
    "https://img.shields.io/github/stars/reader/app",
    "https://api.star-history.com/svg?repos=reader/app",
    "https://camo.githubusercontent.com/hash/68747470733a2f2f696d672e736869656c64732e696f2f7374617273",
    "https://photos.example/illustration",
    "https://photos.example/badge/ceremony.jpg",
    "https://photos.example/A_Badge_Pinning.jpg",
  ])("selects an image by its published size at %s", (url) => {
    expect(
      firstSafeImageUrl(
        `<img src="/icon.png" width="94" height="20"><img src="/unknown">
         <img src="${url}" width="640" height="360"><img src="/other" width="1280" height="720">`,
        "https://example.com",
      ),
    ).toBe(url);
    expect(
      firstSafeImageUrl(
        `<img src="${url}" width="94" height="20"><img src="/story.jpg">`,
        "https://example.com",
      ),
    ).toBe("https://example.com/story.jpg");
  });

  it("keeps a small image when it is the only preview", () => {
    expect(
      firstSafeImageUrl('<img src="/small.jpg" width="96" height="96">', "https://example.com"),
    ).toBe("https://example.com/small.jpg");
  });

  it("uses a responsive photo ahead of an unsized icon when neither has dimensions", () => {
    expect(
      firstSafeImageUrl(
        '<img src="/icon"><img src="/photo.jpg" srcset="/small.jpg 320w, /medium.jpg 720w">',
        "https://example.com",
      ),
    ).toBe("https://example.com/medium.jpg");
  });

  it("chooses a photo over a small badge and excludes non-HTTP image candidates", () => {
    expect(
      firstSafeImageUrl(
        '<img src="https://img.shields.io/badge/build-green" width="94" height="20"><img src="/full.jpg" srcset="javascript:alert(1) 480w, file:///local.jpg 600w, /medium.jpg 800w">',
        "https://example.com",
      ),
    ).toBe("https://example.com/medium.jpg");
  });
});
