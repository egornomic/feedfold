import type { PostMedia } from "./types.js";

export interface TelegramPostMedia extends PostMedia {
    kind: "image" | "video";
}

export interface TelegramArticleMedia {
    items: TelegramPostMedia[];
}

const TELEGRAM_HOST = "t.me";
const CHANNEL_NAME = /^[a-zA-Z0-9_]{5,32}$/;
const POST_ID = /^\d+$/;

interface TelegramPostIdentity {
    channel: string;
    postId: string;
}

function telegramUrlPath(value: string | null): string[] | null {
    if (!value) {
        return null;
    }
    try {
        const url = new URL(value);
        if (url.hostname !== TELEGRAM_HOST) {
            return null;
        }
        return url.pathname.split("/").filter(Boolean);
    } catch {
        return null;
    }
}

export function telegramChannelName(value: string): string | null {
    const path = telegramUrlPath(value);
    if (!path) {
        return null;
    }
    const channel =
        path.length === 1
            ? path[0]
            : path.length === 2 && path[0] === "s"
              ? path[1]
              : null;
    return channel && CHANNEL_NAME.test(channel) ? channel : null;
}

export function telegramPostIdentity(
    value: string | null,
): TelegramPostIdentity | null {
    const path = telegramUrlPath(value);
    const channel = path?.[0];
    const postId = path?.[1];
    if (
        path?.length !== 2 ||
        !channel ||
        !postId ||
        !CHANNEL_NAME.test(channel) ||
        !POST_ID.test(postId)
    ) {
        return null;
    }
    return { channel, postId };
}
