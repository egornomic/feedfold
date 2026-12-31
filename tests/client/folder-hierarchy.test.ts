import { describe, expect, it } from "vitest";
import {
  folderBranchFeedCount,
  folderHierarchy,
  folderPathLabel,
} from "../../src/client/features/feeds/folder-hierarchy.js";
import { folderBranchIds, folderPath, validFolderParent } from "../../src/shared/folder-tree.js";
import { feed, folder } from "../helpers/reader-backlog.js";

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
    const feeds = [
      feed(1, { folderId: 1 }),
      feed(2, { folderId: 3 }),
      feed(3, { folderId: 2 }),
      feed(4),
    ];
    expect(folderBranchFeedCount(1, folders, feeds)).toBe(2);
    expect(folderBranchFeedCount(3, folders, feeds)).toBe(1);
  });

  it("finds all descendants and ancestors when children precede their parents", () => {
    const nested = [folder(5, "News", 3), ...folders];
    expect(folderBranchIds(1, nested)).toEqual(new Set([1, 3, 5]));
    expect(folderPath(5, nested).map((folder) => folder.id)).toEqual([1, 3, 5]);
    expect(folderPath(null, nested)).toEqual([]);
    expect(
      folderBranchFeedCount(1, nested, [feed(1, { folderId: 5 }), feed(2, { folderId: 4 })]),
    ).toBe(1);
    expect(validFolderParent(1, 5, nested)).toBe(false);
    expect(validFolderParent(1, 1, nested)).toBe(false);
    expect(validFolderParent(1, 4, nested)).toBe(true);
    expect(validFolderParent(1, null, nested)).toBe(true);
  });
});
