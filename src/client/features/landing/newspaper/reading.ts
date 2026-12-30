import { stories } from "./stories";

export type PageAction = "close" | "previous" | "next";

export const initialProgress = {
    page: 0,
    reading: false,
    finished: false,
    read: [] as readonly number[],
    unread: stories.map((_, index) => index),
};
export type ReadingProgress = typeof initialProgress;

export function openStory({ read, unread }: ReadingProgress, page: number) {
    return {
        page,
        reading: true,
        finished: false,
        read: read.includes(page) ? read : [...read, page],
        unread: unread.filter((index) => index !== page),
    };
}

export function turnPage(current: ReadingProgress, action: PageAction) {
    const { page, unread, reading } = current;
    if (!reading) {
        return unread[0] === undefined
            ? initialProgress
            : openStory(current, unread[0]);
    }
    if (action === "close" || (action === "next" && !unread.length)) {
        // Keep the page in place until the newspaper fades out.
        return { ...current, reading: false, finished: !unread.length };
    }
    const offset = action === "previous" ? -1 : 1;
    const count = stories.length;
    return openStory(current, (page + offset + count) % count);
}
