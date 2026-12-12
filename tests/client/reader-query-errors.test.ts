// @vitest-environment jsdom
import { act } from "react";
import { assert, expect, it } from "vitest";
import { waitFor } from "./react-harness.js";
import { readerFixture } from "./reader-fixture.js";

it.each(["Feed settings", "Pause feed"])(
  'explains an unsubscribe in another session when the reader selects "%s"',
  async (action) => {
    const fixture = readerFixture("/feeds");
    const { document } = fixture.dom.window;
    const click = async (label: string) => {
      const findButton = () =>
        [...document.querySelectorAll<HTMLButtonElement>("button:enabled")].find(
          (button) => (button.getAttribute("aria-label") ?? button.textContent) === label,
        );
      await waitFor(label, () => !!findButton());
      const button = findButton();
      assert(button);
      await act(async () => {
        button.focus();
        button.click();
      });
    };
    try {
      await fixture.mount();
      await click(`${fixture.feed.title} actions`);
      if (action === "Pause feed") {
        await click("Feed settings");
        await waitFor(
          "loaded feed settings",
          () => document.querySelector('.feed-settings-body[aria-busy="false"]') !== null,
        );
        expect(fixture.failures).toEqual([]);
      }

      fixture.database.feeds.deleteFeed(1, fixture.feed.id);
      await click(action);
      await waitFor("missing feed response", () => fixture.failures.length > 0);
      expect(fixture.failures[0]?.message).toContain("Feed was not found");
      await waitFor(
        "explanation in the dialog",
        () =>
          document
            .querySelector('[role="dialog"] [role="alert"]')
            ?.textContent?.includes("Feed was not found") === true,
      );
      await click("Close");
      await waitFor("dismissed settings", () => document.querySelector('[role="dialog"]') === null);
    } finally {
      await fixture.close();
    }
  },
);
