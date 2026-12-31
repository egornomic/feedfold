import { describe, expect, it } from "vitest";
import {
  articlePullOffset,
  articleSwipeDirection,
  articleSwipeIntent,
  articleSwipeOffset,
} from "../../src/client/features/reader/interaction/article-swipe.js";

describe("article swipe navigation", () => {
  function swipe(dx: number, dy: number, horizontalVelocity: number) {
    return articleSwipeDirection({ startX: 0, startY: 0, endX: dx, endY: dy, horizontalVelocity });
  }

  it("follows a deliberate horizontal swipe, even after 850ms", () => {
    expect(swipe(-100, 10, -0.08)).toBe("next");
    expect(swipe(100, -10, 0.08)).toBe("previous");
    expect(swipe(-100, 10, -100 / 850)).toBe("next");
  });

  it("distinguishes a quick flick from a slow drag, touch wobble or vertical scroll", () => {
    expect(swipe(-52, 4, -52 / 110)).toBe("next");
    expect(swipe(-50, 5, -0.08)).toBeNull();
    expect(swipe(12, 2, 0.24)).toBeNull();
    expect(swipe(-65, -80, -0.8)).toBeNull();
  });

  it("uses the projected release endpoint to continue, cancel, or reverse", () => {
    expect(swipe(-100, 2, 0.2)).toBe("next");
    expect(swipe(-100, 2, 0.5)).toBeNull();
    expect(swipe(-63, 2, 0.5)).toBeNull();
    expect(swipe(-64, 2, 0.5)).toBeNull();
    expect(swipe(-100, 2, 1.8)).toBe("previous");
  });
});

describe("article swipe intent", () => {
  it("waits through ambiguous diagonal movement before choosing an axis", () => {
    expect(articleSwipeIntent(6, 2)).toBe("pending");
    expect(articleSwipeIntent(8, 8)).toBe("pending");
    expect(articleSwipeIntent(12, 4)).toBe("horizontal");
    expect(articleSwipeIntent(4, 12)).toBe("vertical");
  });
});

describe("pulling for the full article", () => {
  it("tracks the pull up to the release point and resists further travel", () => {
    expect(articlePullOffset(0, 60)).toBe(60);
    expect(articlePullOffset(0, 64)).toBe(64);
    expect(articlePullOffset(8, 76)).toBeGreaterThan(64);
    expect(articlePullOffset(8, 76)).toBeLessThan(76);
  });

  it("ignores small movements, upward scrolling and diagonal swipes", () => {
    expect(articlePullOffset(0, 4)).toBe(0);
    expect(articlePullOffset(0, -76)).toBe(0);
    expect(articlePullOffset(90, 76)).toBe(0);
  });
});

describe("article swipe boundaries", () => {
  it("tracks available directions directly and resists unavailable ones", () => {
    expect(articleSwipeOffset(200, 390, true)).toBe(200);

    const resisted = articleSwipeOffset(200, 390, false);
    expect(resisted).toBeGreaterThan(0);
    expect(resisted).toBeLessThan(200);
    expect(articleSwipeOffset(-200, 390, false)).toBeCloseTo(-resisted);
  });
});
