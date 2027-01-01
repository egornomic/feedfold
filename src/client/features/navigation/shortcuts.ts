import { LayoutList, ListTree } from "lucide-react";

export const readingViews = (
    [
        { mode: "magazine", label: "Magazine", icon: LayoutList },
        { mode: "grouped", label: "Grouped", icon: ListTree },
    ] as const
).map((view, index) => ({ ...view, shortcut: String(index + 1) }));

export function jumpShortcut() {
    return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

export const articleDestinations = {
    unread: { key: "u", label: "Unread", state: "unread" },
    saved: { key: "s", label: "Saved", state: "saved" },
    all: { key: "a", label: "All articles", state: "all" },
} as const;

export const pageDestinations = [
    { key: "f", label: "Manage feeds", view: "feeds" },
    { key: "r", label: "Rules", view: "rules" },
    { key: ",", label: "Settings", view: "settings" },
] as const;

export const goToShortcuts = [
    ...Object.values(articleDestinations),
    ...pageDestinations,
];

export const readerShortcuts = {
    next: "J",
    previous: "K",
    read: "U",
    save: "S",
    copy: "C",
    source: "O",
    fullText: "W",
    summary: "M",
    translate: "T",
    refresh: "R",
    smaller: "[",
    larger: "]",
    help: "?",
} as const;

export function shortcutLabel(label: string, key: string, enabled: boolean) {
    return enabled ? `${label} (${key})` : label;
}
