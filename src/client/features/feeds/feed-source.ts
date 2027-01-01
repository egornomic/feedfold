import type { FeedInput } from "../../../shared/api/inputs.js";
import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import {
    type FeedChoices,
    publishedFeedChoices,
} from "../../../shared/feed-preview.js";
import { telegramChannelName } from "../../../shared/telegram.js";
import type { Feed } from "../../../shared/types.js";
import { xTimeline } from "../../../shared/x.js";
import {
    youtubeChannelFeedUrl,
    youtubeFeedChannelId,
} from "../../../shared/youtube.js";

const youtubeHosts = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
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
        const url = websiteUrl(value);
        return xTimeline(url)?.profileUrl ?? url;
    }

    const link = sourceLink(value);
    const handle = value.replace(/^@/, "");

    if (sourceType === "youtube") {
        const base = "https://www.youtube.com";
        if (link && youtubeHosts.has(link.host)) {
            const channelId = youtubeFeedChannelId(link);
            if (channelId) {
                return youtubeChannelFeedUrl(channelId);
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

    const timeline = xTimeline(
        link ?? `https://x.com/${encodeURIComponent(handle)}`,
    );
    if (timeline && !timeline.tab) {
        return timeline.profileUrl;
    }
    throw new Error("Enter an X profile URL or @handle.");
}

export function sourceAddresses(
    website = "",
): Record<AddFeedSourceType, string> {
    return { rss: website, youtube: "", telegram: "", x: "" };
}

export function publishedSubscription(
    { title, feedUrl, siteUrl }: Pick<Feed, "title" | "feedUrl" | "siteUrl">,
    choices: FeedChoices,
): FeedInput {
    return {
        sourceKind: "published",
        title,
        feedUrl,
        siteUrl,
        ...publishedFeedChoices(feedUrl, choices),
    };
}
