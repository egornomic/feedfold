import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import { telegramChannelName } from "../../../shared/telegram.js";
import { isYouTubeChannelFeed } from "../../../shared/youtube.js";

const youtubeHosts = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
]);
const xHosts = new Set([
    "x.com",
    "www.x.com",
    "twitter.com",
    "www.twitter.com",
]);

function websiteUrl(value: string) {
    return /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
}

function sourceLink(value: string) {
    if (!value.includes("/")) {
        return null;
    }
    const url = URL.parse(websiteUrl(value));
    if (
        !url ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
    ) {
        return null;
    }
    return url;
}

export function feedSourceUrl(
    sourceType: AddFeedSourceType,
    input: string,
): string {
    const value = input.trim();
    if (sourceType === "rss") {
        return websiteUrl(value);
    }

    const link = sourceLink(value);
    const handle = value.replace(/^@/, "");

    if (sourceType === "youtube") {
        const base = "https://www.youtube.com";
        if (link && youtubeHosts.has(link.host)) {
            if (isYouTubeChannelFeed(link.href)) {
                const id = link.searchParams.get("channel_id");
                return `${base}/feeds/videos.xml?channel_id=${encodeURIComponent(id ?? "")}`;
            }
            const channel = link.pathname.match(
                /^\/(?:@[^/@]+|(?:channel|user|c)\/[^/]+)(?=\/|$)/,
            );
            if (channel) {
                return base + channel[0];
            }
        }
        if (/^[^\s/@?#]+$/.test(handle)) {
            return `${base}/@${encodeURIComponent(handle)}`;
        }
        throw new Error("Enter a YouTube channel URL or @handle.");
    }

    if (sourceType === "telegram") {
        const channel = telegramChannelName(
            link?.href ?? `https://t.me/${encodeURIComponent(handle)}`,
        );
        if (channel) {
            return `https://t.me/${channel}`;
        }
        throw new Error("Enter a public Telegram channel URL or @handle.");
    }

    const profile =
        link && xHosts.has(link.host)
            ? link.pathname.slice(1).replace(/\/$/, "")
            : handle;
    if (/^[A-Za-z0-9_]{1,15}$/.test(profile)) {
        return `https://x.com/${profile}`;
    }
    throw new Error("Enter an X profile URL or @handle.");
}
