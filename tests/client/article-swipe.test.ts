import { describe, expect, it } from "vitest";
import { pullOffset, swipeDirection, swipeIntent, swipeOffset } from "../../src/client/ui/swipe.js";

describe("article swipe navigation", () => {
  function swipe(dx: number, dy: number, horizontalVelocity: number) {
    return swipeDirection({ startX: 0, startY: 0, endX: dx, endY: dy, horizontalVelocity });
  }

  it("follows a long horizontal drag in either direction, even at low speed", () => {
    expect(swipe(-100, 10, -0.08)).toBe("next");
    expect(swipe(100, -10, 0.08)).toBe("previous");
  });

  it("distinguishes a quick flick from a slow drag, touch wobble or vertical scroll", () => {
    expect(swipe(-50, 5, -0.5)).toBe("next");
    expect(swipe(-50, 5, -0.08)).toBeNull();
    expect(swipe(12, 2, 0.24)).toBeNull();
    expect(swipe(-65, -80, -0.8)).toBeNull();
  });

  it("uses the projected release endpoint to continue, cancel, or reverse", () => {
    expect(swipe(-100, 2, 0.2)).toBe("next");
    expect(swipe(-100, 2, 0.5)).toBeNull();
    expect(swipe(-100, 2, 1.8)).toBe("previous");
  });
});

describe("article swipe intent", () => {
  it("waits through ambiguous diagonal movement before choosing an axis", () => {
    expect(swipeIntent(6, 2)).toBe("pending");
    expect(swipeIntent(8, 8)).toBe("pending");
    expect(swipeIntent(12, 4)).toBe("horizontal");
    expect(swipeIntent(4, 12)).toBe("vertical");
  });
});

describe("pulling for the full article", () => {
  it("tracks a downward pull and resists travel past the release point", () => {
    expect(pullOffset(0, 4)).toBe(0);
    expect(pullOffset(0, -76)).toBe(0);
    expect(pullOffset(90, 76)).toBe(0);
    expect(pullOffset(0, 64)).toBe(64);
    expect(pullOffset(8, 76)).toBeGreaterThan(64);
    expect(pullOffset(8, 76)).toBeLessThan(76);
  });
});

describe("article swipe boundaries", () => {
  it("tracks available directions directly and resists unavailable ones", () => {
    expect(swipeOffset(200, 390, true)).toBe(200);

    const resisted = swipeOffset(200, 390, false);
    expect(resisted).toBeGreaterThan(0);
    expect(resisted).toBeLessThan(200);
    expect(swipeOffset(-200, 390, false)).toBeCloseTo(-resisted);
  });
});
