import { describe, expect, it } from "vitest";
import { byFolderName, folderTree } from "../../src/client/library/folders.js";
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
    const tree = folderTree(folders.toSorted(byFolderName));
    expect([...tree.paths]).toEqual([
      [1, "Personal"],
      [3, "Personal / Reading"],
      [2, "Work"],
      [4, "Work / Reading"],
    ]);
    expect(tree.label(3)).toBe("Personal / Reading");
    expect(tree.label(null)).toBe("Top level");
  });

  it("counts feeds across the complete folder branch", () => {
    const feeds = [
      feed(1, { folderId: 1 }),
      feed(2, { folderId: 3 }),
      feed(3, { folderId: 2 }),
      feed(4),
    ];
    const tree = folderTree(folders, feeds);
    expect(tree.topLevel.feeds.map((item) => item.id)).toEqual([4]);
    expect(tree.roots).toMatchObject([
      { folder: { name: "Work" }, feedCount: 1 },
      {
        folder: { name: "Personal" },
        feedCount: 2,
        children: [{ folder: { name: "Reading" }, feedCount: 1 }],
      },
    ]);
  });

  it("finds all descendants and ancestors when children precede their parents", () => {
    const nested = [folder(5, "News", 3), ...folders];
    expect(folderBranchIds(1, nested)).toEqual(new Set([1, 3, 5]));
    expect(folderPath(5, nested).map((folder) => folder.id)).toEqual([1, 3, 5]);
    expect(folderPath(null, nested)).toEqual([]);
    const tree = folderTree(nested, [feed(1, { folderId: 5 }), feed(2, { folderId: 4 })]);
    expect(tree.roots.map(({ feedCount }) => feedCount)).toEqual([1, 1]);
    expect(validFolderParent(1, 5, nested)).toBe(false);
    expect(validFolderParent(1, 1, nested)).toBe(false);
    expect(validFolderParent(1, 4, nested)).toBe(true);
    expect(validFolderParent(1, null, nested)).toBe(true);
  });
});
