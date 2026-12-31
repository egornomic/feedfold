import { describe, expect, it } from "vitest";
import {
  drawerSwipeDismisses,
  drawerSwipeOffset,
} from "../../src/client/features/navigation/drawer-swipe.js";

describe("navigation drawer swipe", () => {
  it("tracks the drag from the current position and stops at the closed edge", () => {
    expect(drawerSwipeOffset(0, -90, 300)).toBe(-90);
    expect(drawerSwipeOffset(-120, 40, 300)).toBe(-80);
    expect(drawerSwipeOffset(0, -500, 300)).toBe(-300);
  });

  it("stretches with resistance when dragged further open", () => {
    const offset = drawerSwipeOffset(0, 120, 300);
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThan(120);
  });

  it("closes after a slow drag across 40% of its width", () => {
    expect(drawerSwipeDismisses(-120, -50, 300)).toBe(true);
    expect(drawerSwipeDismisses(-110, -50, 300)).toBe(false);
  });

  it("closes only for a quick flick that ends toward the closed edge", () => {
    expect(drawerSwipeDismisses(-40, -800, 300)).toBe(true);
    expect(drawerSwipeDismisses(10, -800, 300)).toBe(false);
    expect(drawerSwipeDismisses(-40, 800, 300)).toBe(false);
  });
});
