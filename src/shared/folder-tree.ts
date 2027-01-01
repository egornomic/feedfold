import type { RuleScope } from "./rules.js";
import type { Article, Folder } from "./types.js";

type FolderNode = Pick<Folder, "id" | "parentId">;

export function folderPath<T extends FolderNode>(
    folderId: number | null,
    folders: readonly T[],
): T[] {
    const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
    const path: T[] = [];
    let current = folderId === null ? undefined : foldersById.get(folderId);
    while (current) {
        path.unshift(current);
        current =
            current.parentId === null
                ? undefined
                : foldersById.get(current.parentId);
    }
    return path;
}

// Only rules on ancestors the item enters or leaves can change after a move.
export function changedFolderScopes(
    before: number | null,
    after: number | null,
    folders: readonly FolderNode[],
) {
    const pathIds = (id: number | null) =>
        new Set(folderPath(id, folders).map((folder) => folder.id));
    const previous = pathIds(before);
    const current = pathIds(after);
    return {
        entered: [...current].filter((id) => !previous.has(id)),
        left: [...previous].filter((id) => !current.has(id)),
    };
}

export function folderBranchIds(
    rootId: number,
    folders: readonly FolderNode[],
): Set<number> {
    const byParent = Map.groupBy(folders, (folder) => folder.parentId);
    const ids = new Set([rootId]);
    for (const id of ids) {
        for (const child of byParent.get(id) ?? []) {
            ids.add(child.id);
        }
    }
    return ids;
}

export function validFolderParent(
    id: number,
    parentId: number | null,
    folders: readonly FolderNode[],
): boolean {
    return parentId === null || !folderBranchIds(id, folders).has(parentId);
}

export function ruleScope(
    { feedId, folderId }: RuleScope,
    folders: readonly FolderNode[],
) {
    const branch =
        folderId === null ? null : folderBranchIds(folderId, folders);
    return (article: Pick<Article, "feedId" | "folderId">) =>
        (feedId === null || feedId === article.feedId) &&
        (!branch ||
            (article.folderId !== null && branch.has(article.folderId)));
}
