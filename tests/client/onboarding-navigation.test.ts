import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { feedSourceKey } from "../../src/client/features/feeds/feed-source.js";
import {
  finishOnboarding,
  onboardingSource,
  saveOnboardingSource,
} from "../../src/client/features/onboarding/onboarding-state.js";
import { exposeBrowserGlobals } from "./react-harness.js";

describe("onboarding source selection", () => {
  it("resumes the selected source per account until that reader finishes setup", () => {
    const browser = new JSDOM("", { url: "https://feedfold.test" });
    const restore = exposeBrowserGlobals(browser.window);
    try {
      expect(onboardingSource("new-reader")).toBeNull();
      saveOnboardingSource("other-reader", "x");
      for (const source of ["rss", "telegram", "x", "youtube"] as const) {
        saveOnboardingSource("new-reader", source);
        expect(onboardingSource("new-reader")).toBe(source);
      }
      finishOnboarding("new-reader");
      expect(onboardingSource("new-reader")).toBeNull();
      expect(onboardingSource("other-reader")).toBe("x");
    } finally {
      restore();
      browser.window.close();
    }
  });

  it.each([
    ["https://x.com/NASA", "https://x.com/nasa/rss"],
    ["https://twitter.com/NASA/with_replies/rss", "https://x.com/nasa/rss"],
    ["https://t.me/Telegram", "https://t.me/s/telegram"],
  ])("recognizes %s when already subscribed with a different spelling", (profile, feed) => {
    expect(feedSourceKey(profile)).toBe(feedSourceKey(feed));
  });

  it("keeps channels, profiles and case-sensitive feed addresses distinct", () => {
    const feeds = [
      "https://www.nasa.gov/feed/",
      "https://x.com/NASA",
      "https://x.com/NASA/media",
      "https://www.youtube.com/feeds/videos.xml?channel_id=UCAb",
      "https://www.youtube.com/feeds/videos.xml?channel_id=UCab",
      "https://example.com/Research",
      "https://example.com/research",
    ];
    expect(new Set(feeds.map(feedSourceKey)).size).toBe(feeds.length);
  });
});
