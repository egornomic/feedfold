import { describe, expect, it } from "vitest";
import { filterFeeds } from "../../src/client/features/feeds/feed-filters.js";
import { visibleFeedStatus } from "../../src/client/library/feed-status.js";
import { folderTree } from "../../src/client/library/folders.js";
import { feed, folder } from "../helpers/reader-backlog.js";

describe("feed filters", () => {
  it("matches the status users see in the feed table", () => {
    expect(visibleFeedStatus(feed(1))).toBe("healthy");
    expect(visibleFeedStatus(feed(2, { deliveryError: "Storage full" }))).toBe("needs_attention");
    expect(visibleFeedStatus(feed(2, { refreshing: true }))).toBe("refreshing");
    expect(visibleFeedStatus(feed(3, { paused: true }))).toBe("paused");
    expect(
      visibleFeedStatus(
        feed(4, {
          lastErrorKind: "http",
          paused: true,
          refreshing: true,
        }),
      ),
    ).toBe("needs_attention");
  });

  it("combines feed type and visible status without changing order", () => {
    const feeds = [
      feed(1),
      feed(2, { sourceKind: "web" }),
      feed(3, { sourceKind: "web", lastErrorKind: "selection_broken" }),
      feed(4, { lastErrorKind: "http" }),
    ];

    expect(
      filterFeeds(feeds, folderTree([]).label, {
        query: "",
        type: "web",
        status: "needs_attention",
      }).map(({ id }) => id),
    ).toEqual([3]);
    expect(
      filterFeeds(feeds, folderTree([]).label, {
        query: "",
        type: "all",
        status: "needs_attention",
      }).map(({ id }) => id),
    ).toEqual([3, 4]);
    expect(
      filterFeeds(feeds, folderTree([]).label, { query: "", type: "published", status: "all" }).map(
        ({ id }) => id,
      ),
    ).toEqual([1, 4]);
  });

  it("searches feed identity and folder paths case-insensitively", () => {
    const folders = [folder(1, "Personal"), folder(2, "Reading", 1)];
    const feeds = [
      feed(1, { title: "Signal Notes", folderId: 2 }),
      feed(2, { title: "Elsewhere", feedUrl: "https://example.com/special.xml" }),
    ];

    expect(
      filterFeeds(feeds, folderTree(folders).label, {
        query: "personal / reading",
        type: "all",
        status: "all",
      }).map(({ id }) => id),
    ).toEqual([1]);
    expect(
      filterFeeds(feeds, folderTree(folders).label, {
        query: "SPECIAL.XML",
        type: "all",
        status: "all",
      }).map(({ id }) => id),
    ).toEqual([2]);
  });
});
