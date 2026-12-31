// @vitest-environment jsdom
import { act } from "react";
import { assert, expect, it } from "vitest";
import { waitFor } from "./react-harness.js";
import { readerFixture } from "./reader-fixture.js";

async function click(document: Document, selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector);
  assert(button, `Missing control: ${selector}`);
  await act(async () => button.click());
}

it("keeps the sidebar choice across keyboard navigation and returns focus after cancelling a folder", async () => {
  const fixture = readerFixture();
  const { document } = fixture.dom.window;
  const key = async (key: string) => {
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new fixture.dom.window.KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
  };
  try {
    await fixture.mount();
    await waitFor("reader", () => !!document.querySelector(".article-open-button"));
    await click(document, '[aria-label="Hide sidebar"]');
    await key("g");
    await key("f");
    await waitFor(
      "feeds page",
      () => document.querySelector(".page-header h1")?.textContent === "Manage feeds",
    );
    expect(fixture.dom.window.location.pathname).toBe("/feeds");
    await click(document, '[aria-label="Show sidebar"]');
    expect(document.querySelector('[aria-label="Hide sidebar"]')).not.toBeNull();
    await click(document, '[role="tab"][id="folders-tab"]');
    const addFolder = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Add folder",
    );
    assert(addFolder);
    await act(async () => {
      addFolder.focus();
      addFolder.click();
    });
    await waitFor("new folder dialog", () => document.querySelector('[role="dialog"]') !== null);
    const dialog = document.querySelector('[role="dialog"]');
    assert(dialog);
    await waitFor("focus inside the folder dialog", () => dialog.contains(document.activeElement));
    await key("Escape");
    await waitFor("focus to return to Add folder", () => document.activeElement === addFolder);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fixture.database.bootstrap.getBootstrap(1).folders).toEqual([]);
  } finally {
    await fixture.close();
  }
});
