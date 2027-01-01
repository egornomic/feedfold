import { storeItem } from "../platform/browser-storage.js";

interface ReadingPosition {
    id: number;
    full: boolean;
    block: number;
    offset: number;
    atEnd?: boolean;
}

export function createReadingProgress(storage: Storage | null, key: string) {
    const read = (): ReadingPosition[] =>
        JSON.parse(storage?.getItem(key) ?? "[]");
    return {
        get(id: number): ReadingPosition | undefined {
            const resume = window.history.state?.[key];
            return resume?.id === id
                ? resume
                : read().find((item) => item.id === id);
        },
        resumeAfterUpdate(position: ReadingPosition | null) {
            window.history.replaceState(
                { ...window.history.state, [key]: position },
                "",
            );
        },
        save(id: number, position: Omit<ReadingPosition, "id"> | null) {
            const recent = read().filter((item) => item.id !== id);
            if (position) {
                recent.unshift({ id, ...position });
            }
            storeItem(storage, key, JSON.stringify(recent.slice(0, 100)));
        },
    };
}
