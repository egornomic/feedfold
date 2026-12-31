import { describe, expect, it } from "vitest";
import {
  articleSwipeDirection,
  articleSwipeDownAction,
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

describe("article swipe-down action", () => {
  it("accepts only a deliberate downward swipe", () => {
    expect(articleSwipeDownAction({ startX: 190, startY: 120, endX: 198, endY: 196 })).toBe(true);
    expect(articleSwipeDownAction({ startX: 190, startY: 120, endX: 190, endY: 180 })).toBe(false);
    expect(articleSwipeDownAction({ startX: 190, startY: 196, endX: 190, endY: 120 })).toBe(false);
    expect(articleSwipeDownAction({ startX: 190, startY: 120, endX: 280, endY: 196 })).toBe(false);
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
