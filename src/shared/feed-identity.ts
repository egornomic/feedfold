import { telegramChannelName } from "./telegram.js";
import type { Feed } from "./types.js";
import { xTimeline } from "./x.js";
import { resolveYouTubeFeed } from "./youtube.js";

// Only channel names are case-insensitive. Keep YouTube IDs, search
// parameters and ordinary publisher paths exactly as supplied.
export function channelKey(url: string): string | null {
    const telegram = telegramChannelName(url);
    if (telegram) {
        return `https://t.me/${telegram.toLowerCase()}`;
    }
    const timeline = xTimeline(url);
    if (timeline) {
        const feed = new URL(timeline.feedUrl);
        feed.pathname = feed.pathname.toLowerCase();
        return feed.href;
    }
    return resolveYouTubeFeed(url);
}

export function feedSourceKey(url: string): string {
    return channelKey(url) ?? url;
}

export function subscriptionKey(feed: Feed) {
    return feed.sourceKind === "web"
        ? feed.webSelectionId
        : feedSourceKey(feed.feedUrl);
}
