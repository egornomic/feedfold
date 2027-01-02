import { stories } from "./stories";

export type PageAction = "close" | "previous" | "next";

const pages = stories.map((_, index) => index);

// The guide uses the order of discovery. The remaining headlines and
// the sound of the rain both follow that same reading history.
function progress(page: number, reading: boolean, read: readonly number[]) {
    const unread = pages.filter((index) => !read.includes(index));
    return {
        page,
        reading,
        read,
        unread,
        unreadFraction: unread.length / pages.length,
        finished: !reading && unread.length === 0,
    };
}

export const initialProgress = progress(0, false, []);
export type ReadingProgress = ReturnType<typeof progress>;

export function openStory({ read }: ReadingProgress, page: number) {
    return progress(page, true, read.includes(page) ? read : [...read, page]);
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
        return progress(page, false, current.read);
    }
    const offset = action === "previous" ? -1 : 1;
    const count = pages.length;
    return openStory(current, (page + offset + count) % count);
}
