import type { Article, Folder, Rule } from "./types.js";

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

export function folderBranchIds(
    rootId: number,
    folders: readonly FolderNode[],
): Set<number> {
    const ids = new Set([rootId]);
    let found = true;
    while (found) {
        found = false;
        for (const folder of folders) {
            if (
                folder.parentId !== null &&
                ids.has(folder.parentId) &&
                !ids.has(folder.id)
            ) {
                ids.add(folder.id);
                found = true;
            }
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
    { feedId, folderId }: Pick<Rule, "feedId" | "folderId">,
    folders: readonly FolderNode[],
) {
    const branch =
        folderId === null ? null : folderBranchIds(folderId, folders);
    return (article: Pick<Article, "feedId" | "folderId">) =>
        (feedId === null || feedId === article.feedId) &&
        (!branch ||
            (article.folderId !== null && branch.has(article.folderId)));
}
