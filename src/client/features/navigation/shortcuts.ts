import { LayoutList, ListTree } from "lucide-react";
import { useEffect } from "react";

export const readingViews = (
    [
        { mode: "magazine", label: "Magazine", icon: LayoutList },
        { mode: "grouped", label: "Grouped", icon: ListTree },
    ] as const
).map((view, index) => ({ ...view, shortcut: String(index + 1) }));

export function jumpShortcut() {
    return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

export function canOpenSearch(kind: "find" | "jump") {
    // The drawer offers Jump. The import menu stays mounted for its file input.
    const dialog =
        kind === "jump" ? '[role="dialog"]:not(.sidebar)' : '[role="dialog"]';
    return !document.querySelector(
        `${dialog}:not([inert]), [role="menu"][data-open]`,
    );
}

export function isSearchShortcut(event: KeyboardEvent, kind: "find" | "jump") {
    return (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === (kind === "find" ? "f" : "k") &&
        !event.defaultPrevented &&
        !event.shiftKey &&
        !event.altKey &&
        canOpenSearch(kind)
    );
}

// Browser Find only sees the rows currently mounted in a virtual list.
export function useFindShortcut(onFind: (() => void) | null) {
    useEffect(() => {
        if (!onFind) {
            return;
        }
        const find = (event: KeyboardEvent) => {
            if (isSearchShortcut(event, "find")) {
                event.preventDefault();
                onFind();
            }
        };
        window.addEventListener("keydown", find);
        return () => window.removeEventListener("keydown", find);
    }, [onFind]);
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
