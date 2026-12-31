// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  clearReaderPreferences,
  createReaderPreferencesStore,
} from "../../src/client/features/reader/reader-preferences.js";

const open = (id = "alice") => createReaderPreferencesStore(id).getState();

describe("account reader preferences", () => {
  afterEach(() => localStorage.clear());

  it("keeps reading positions separate for accounts and preserves saves from other tabs", () => {
    const first = open().progress;
    const second = open().progress;
    const position = { block: 10, offset: 4, full: false };
    first.save(1, position);
    second.save(2, position);
    expect(open().progress.get(1)).toMatchObject(position);
    expect(open("bob").progress.get(1)).toBeUndefined();
    open("bob").progress.save(1, position);
    first.save(1, null);
    expect(second.get(1)).toBeUndefined();
    expect(first.get(2)).toMatchObject(position);
    clearReaderPreferences("alice");
    expect(open().progress.get(2)).toBeUndefined();
    expect(open("bob").progress.get(1)).toMatchObject(position);
  });

  it("remembers only the last five distinct destinations per account across reloads", () => {
    const { rememberDestination } = open();
    for (const key of ["feed:1", "folder:1", "feed:2", "feed:3", "feed:4", "feed:5", "feed:2"]) {
      rememberDestination(key);
    }
    expect(open().recentDestinations).toEqual(["feed:2", "feed:5", "feed:4", "feed:3", "folder:1"]);
    expect(open("bob").recentDestinations).toEqual([]);
  });

  it("keeps the unread display choice when another tab saves its theme", () => {
    const reader = open();
    const settings = open();
    settings.setShowUnreadCounts(true);
    reader.setTheme("light");
    expect(open()).toMatchObject({ showUnreadCounts: true, theme: "light" });
    expect(open("bob").showUnreadCounts).toBe(false);
  });

  it("restores each account's choices and resets only the deleted account", () => {
    const defaults = open();
    const alice = open();
    alice.setReadingMode("grouped");
    alice.setTheme("light");
    alice.setColorPalette("light", "sand");
    alice.setColorPalette("dark", "slate");
    alice.setArticleFontSize((current) => current + 2);
    alice.toggleDesktopSidebar();

    const bob = open("bob");
    const initial = {
      readingMode: "magazine",
      theme: "auto",
      colorPalettes: defaults.colorPalettes,
      articleFontSize: 18,
      desktopSidebarCollapsed: false,
    };
    expect(bob).toMatchObject(initial);
    bob.setTheme("dark");
    bob.setColorPalette("dark", "sand");

    expect(open()).toMatchObject({
      readingMode: "grouped",
      theme: "light",
      articleFontSize: 20,
      colorPalettes: { light: "sand", dark: "slate" },
      desktopSidebarCollapsed: true,
    });
    clearReaderPreferences("alice");
    expect(open()).toMatchObject(initial);
    expect(open("bob")).toMatchObject({ theme: "dark", colorPalettes: { dark: "sand" } });
  });

  it.each([
    [15, 16],
    [24, 23],
  ])("clamps text size %i both immediately and after reopening", (size, expected) => {
    const reader = createReaderPreferencesStore("alice");
    reader.getState().setArticleFontSize(size);
    expect(reader.getState().articleFontSize).toBe(expected);
    expect(open().articleFontSize).toBe(expected);
  });

  it.each([
    ["12", 16],
    ["30", 23],
    ["not-a-size", 18],
  ])("restores a usable font size from %s", (saved, expected) => {
    localStorage.setItem("feedfold-account-alice-article-font-size", saved);
    expect(open().articleFontSize).toBe(expected);
  });
});
