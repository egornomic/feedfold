import type { Feed, Folder } from "../../shared/types.js";

export interface FolderBranch<F extends Folder | null = Folder> {
    folder: F;
    path: string;
    children: FolderBranch[];
    feeds: Feed[];
    feedCount: number;
}

// The sidebar follows the saved positions. Folder management and pickers
// can pass folders in alphabetical order without changing their positions.
export function folderTree(folders: Folder[], feeds: Feed[] = []) {
    const childrenByParent = Map.groupBy(folders, (folder) => folder.parentId);
    const feedsByFolder = Map.groupBy(feeds, (feed) => feed.folderId);
    const paths = new Map<number, string>();

    function branches(parentId: number | null, prefix: string): FolderBranch[] {
        return (childrenByParent.get(parentId) ?? []).map((folder) => {
            const path = prefix + folder.name;
            paths.set(folder.id, path);
            const children = branches(folder.id, `${path} / `);
            const direct = feedsByFolder.get(folder.id) ?? [];
            return {
                folder,
                path,
                children,
                feeds: direct,
                feedCount: children.reduce(
                    (total, child) => total + child.feedCount,
                    direct.length,
                ),
            };
        });
    }

    const roots = branches(null, "");
    const topFeeds = feedsByFolder.get(null) ?? [];
    const topLevel: FolderBranch<null> = {
        folder: null,
        path: "Top level",
        children: [],
        feeds: topFeeds,
        feedCount: topFeeds.length,
    };
    return {
        roots,
        topLevel,
        paths,
        label: (id: number | null) =>
            id === null ? topLevel.path : (paths.get(id) ?? ""),
    };
}

export function byFolderName(left: Folder, right: Folder) {
    return left.name.localeCompare(right.name);
}

export function folderOptions(
    folders: Folder[],
    root: string,
    excluded?: Set<number>,
) {
    const { label } = folderTree(folders);
    return [
        { value: "", label: root },
        ...folders
            .filter((folder) => !excluded?.has(folder.id))
            .map((folder) => ({
                value: String(folder.id),
                label: label(folder.id),
            })),
    ];
}
