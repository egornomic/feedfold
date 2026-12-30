import { stories } from "./stories";

const pages = stories.map((_, index) => index);
export type PageAction = "close" | "previous" | "next";

function readingProgress(page: number | null, read: readonly number[]) {
    const unread = pages.filter((index) => !read.includes(index));
    return { page, read, unread, finished: page === null && !unread.length };
}

export const initialProgress = readingProgress(null, []);
export type ReadingProgress = typeof initialProgress;

export function openStory({ read }: ReadingProgress, page: number) {
    return readingProgress(page, read.includes(page) ? read : [...read, page]);
}

export function turnPage(current: ReadingProgress, action: PageAction) {
    const { page, read, unread } = current;
    if (page === null) {
        return unread[0] === undefined
            ? initialProgress
            : openStory(current, unread[0]);
    }
    if (action === "close" || (action === "next" && !unread.length)) {
        return readingProgress(null, read);
    }
    const offset = action === "previous" ? -1 : 1;
    return openStory(current, (page + offset + pages.length) % pages.length);
}
