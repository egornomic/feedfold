import { describe, expect, it } from "vitest";
import { firstSafeImageUrl } from "../../src/server/content/images.js";

describe("article thumbnails", () => {
  it.each([
    [300, 240, "308"],
    [2300, 1380, "400"],
    [1200, 400, "720"],
    [941, 32, "original"],
  ])("keeps enough detail for a 2× crop of a %i × %i image", (width, height, size) => {
    expect(
      firstSafeImageUrl(
        `<img src="/original" width="${width}" height="${height}"
          srcset="/720 720w, /308 308w, /400 400w, /1456 1456w">`,
        "https://example.com/article",
      ),
    ).toBe(`https://example.com/${size}`);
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

  it("preserves a signed image URL when no variant is large enough", () => {
    const url = "https://images.example.com/max/2000/photo.jpg?w=2500&signature=abc%2Bdef";
    expect(
      firstSafeImageUrl(`<img src="${url}" srcset="/small.jpg 240w">`, "https://example.com"),
    ).toBe(url);
  });

  it("uses the first large image even when its address looks like a badge", () => {
    const url = "https://img.shields.io/badge/build-green";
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
