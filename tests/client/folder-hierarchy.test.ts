import { describe, expect, it } from "vitest";
import {
  folderBranchFeedCount,
  folderHierarchy,
  folderPathLabel,
} from "../../src/client/features/feeds/folder-hierarchy.js";
import { folderBranchIds, folderPath, validFolderParent } from "../../src/shared/folder-tree.js";
import type { Feed, Folder } from "../../src/shared/types.js";

function folder(id: number, name: string, parentId: number | null = null): Folder {
  return {
    id,
    name,
    parentId,
    position: id,
    ordering: null,
    sortDirection: "newest",
    unreadCount: 0,
  };
}

function feed(id: number, folderId: number | null): Feed {
  return {
    id,
    title: `Feed ${id}`,
    feedUrl: `https://example.com/${id}.xml`,
    siteUrl: "https://example.com",
    folderId,
    sourceKind: "published",
    lastError: null,
    lastErrorKind: null,
    deliveryError: null,
    sortDirection: null,
    lastMatchCount: null,
    lastHttpStatus: 200,
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextPollAt: null,
    refreshing: false,
    paused: false,
    pollIntervalMinutes: 20,
    lastPostAt: null,
    createdAt: "2026-07-27T12:00:00.000Z",
    unreadCount: 0,
    totalCount: 0,
  };
}

describe("folder hierarchy", () => {
  const folders = [
    folder(3, "Reading", 1),
    folder(2, "Work"),
    folder(1, "Personal"),
    folder(4, "Reading", 2),
  ];

  it("orders folders as a tree and gives duplicate names distinct paths", () => {
    expect(
      folderHierarchy(folders).map(({ folder, depth, path }) => [folder.id, depth, path]),
    ).toEqual([
      [1, 0, "Personal"],
      [3, 1, "Personal / Reading"],
      [2, 0, "Work"],
      [4, 1, "Work / Reading"],
    ]);
    expect(folderPathLabel(3, folders)).toBe("Personal / Reading");
    expect(folderPathLabel(null, folders)).toBe("Top level");
  });

  it("counts feeds across the complete folder branch", () => {
    const feeds = [feed(1, 1), feed(2, 3), feed(3, 2), feed(4, null)];
    expect(folderBranchFeedCount(1, folders, feeds)).toBe(2);
    expect(folderBranchFeedCount(3, folders, feeds)).toBe(1);
  });

  it("finds all descendants and ancestors when children precede their parents", () => {
    const nested = [folder(5, "News", 3), ...folders];
    expect(folderBranchIds(1, nested)).toEqual(new Set([1, 3, 5]));
    expect(folderPath(5, nested).map((folder) => folder.id)).toEqual([1, 3, 5]);
    expect(folderPath(null, nested)).toEqual([]);
    expect(folderBranchFeedCount(1, nested, [feed(1, 5), feed(2, 4)])).toBe(1);
    expect(validFolderParent(1, 5, nested)).toBe(false);
    expect(validFolderParent(1, 1, nested)).toBe(false);
    expect(validFolderParent(1, 4, nested)).toBe(true);
    expect(validFolderParent(1, null, nested)).toBe(true);
  });
});
