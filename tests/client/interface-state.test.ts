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

it("shares navigation, preferences, and panel controls across the reader and management pages", async () => {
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
    await waitFor("reader", () => document.querySelector(".reading-workspace") !== null);
    await click(document, '[aria-label="Hide sidebar"]');
    expect(document.querySelector(".app-shell")?.classList.contains("is-sidebar-collapsed")).toBe(
      true,
    );
    await click(document, '[aria-label="Show sidebar"]');
    expect(document.querySelector(".app-shell")?.classList.contains("is-sidebar-collapsed")).toBe(
      false,
    );

    await fixture.setCompactViewport(true);
    await click(document, '.reader-toolbar [aria-label="Open navigation"]');
    expect(document.querySelector(".nav-scrim.is-open")).not.toBeNull();
    await key("Escape");
    expect(document.querySelector(".nav-scrim.is-open")).toBeNull();
    await click(document, '.reader-toolbar [aria-label="Open navigation"]');
    await click(document, ".nav-scrim");
    expect(document.querySelector(".nav-scrim.is-open")).toBeNull();

    await key("?");
    await waitFor("shortcut help", () => document.querySelector('[role="dialog"]') !== null);
    const beforeSize = document.documentElement.style.getPropertyValue("--article-font-size");
    await key("]");
    expect(document.documentElement.style.getPropertyValue("--article-font-size")).toBe(beforeSize);
    await key("Escape");
    await waitFor("dismissed shortcuts", () => document.querySelector('[role="dialog"]') === null);
    await key("]");
    expect(document.documentElement.style.getPropertyValue("--article-font-size")).toBe(
      "1.1875rem",
    );

    await key("g");
    await key("f");
    await waitFor(
      "feeds page",
      () => document.querySelector(".page-header h1")?.textContent === "Manage feeds",
    );
    expect(fixture.dom.window.location.pathname).toBe("/feeds");
    await click(document, '.page-header [aria-label="Open navigation"]');
    expect(document.querySelector(".nav-scrim.is-open")).not.toBeNull();
    await key("Escape");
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
