import type { BootstrapData } from "../../../shared/types.js";
import { folderTree } from "../../library/folders.js";

export function jumpShortcut() {
    return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

export const goToShortcuts = [
    { key: "u", label: "Unread", state: "unread" },
    { key: "s", label: "Saved", state: "saved" },
    { key: "a", label: "All articles", state: "all" },
    { key: "f", label: "Manage feeds", view: "feeds" },
    { key: "r", label: "Rules", view: "rules" },
    { key: ",", label: "Settings", view: "settings" },
] as const;

export interface Destination {
    key: string;
    scope: "feed" | "folder";
    id: number;
    name: string;
    path: string;
    unreadCount: number;
}

export function destinations({
    feeds,
    folders,
}: Pick<BootstrapData, "feeds" | "folders">) {
    const { paths } = folderTree(folders);
    const items: Destination[] = [];
    function add(
        scope: Destination["scope"],
        id: number,
        name: string,
        parent: number | null,
        unreadCount: number,
    ) {
        items.push({
            key: `${scope}:${id}`,
            scope,
            id,
            name,
            unreadCount,
            path: parent === null ? "" : (paths.get(parent) ?? ""),
        });
    }
    for (const folder of folders) {
        add(
            "folder",
            folder.id,
            folder.name,
            folder.parentId,
            folder.unreadCount,
        );
    }
    for (const feed of feeds) {
        add("feed", feed.id, feed.title, feed.folderId, feed.unreadCount);
    }
    return items.sort(
        (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
    );
}

export function jumpResults(
    items: Destination[],
    recent: string[],
    input: string,
) {
    const query = input.trim().toLowerCase();
    if (!query) {
        const byKey = new Map(items.map((item) => [item.key, item]));
        return [
            {
                label: "Recent",
                items: recent.flatMap((key) => byKey.get(key) ?? []),
            },
            {
                label: "Subscriptions",
                items: items.filter((item) => !recent.includes(item.key)),
            },
        ].filter((group) => group.items.length > 0);
    }
    const terms = query.split(/\s+/);
    const exact: Destination[] = [];
    const prefixes: Destination[] = [];
    const matches: Destination[] = [];
    for (const item of items) {
        const name = item.name.toLowerCase();
        if (name === query) {
            exact.push(item);
        } else if (name.startsWith(query)) {
            prefixes.push(item);
        } else {
            const text = `${name} ${item.path.toLowerCase()}`;
            if (terms.every((term) => text.includes(term))) {
                matches.push(item);
            }
        }
    }
    const results = [...exact, ...prefixes, ...matches];
    return results.length ? [{ label: "Results", items: results }] : [];
}
