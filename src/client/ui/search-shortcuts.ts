import { useEffect } from "react";

function canOpenSearch(kind: "find" | "jump") {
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
