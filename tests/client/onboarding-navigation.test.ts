import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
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
});
