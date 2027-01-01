export interface YouTubeStatus {
    available: boolean;
    connected: boolean;
    channelTitle: string | null;
    lastSyncAt: string | null;
    nextSyncAt: string | null;
    feedCount: number;
    error: string | null;
}

export interface YouTubeMedia {
    provider: "youtube";
    type: "video" | "short";
    embedUrl: string;
    thumbnailUrl: string;
    viewCount: number | null;
}

interface YouTubeMediaDetails {
    videoId?: string | null;
    thumbnailUrl?: string | null;
    viewCount?: number | null;
}

const CHANNEL_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
]);
export const YOUTUBE_CHANNEL_ID = /^UC[\w-]{22}$/;

export function isYouTubeHost(url: URL): boolean {
    return (
        CHANNEL_HOSTS.has(url.host) &&
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password
    );
}

export function youtubeVideoId(
    parsed: URL,
    publishedId?: string | null,
): string | null {
    if (parsed.hostname !== "youtu.be" && !CHANNEL_HOSTS.has(parsed.hostname)) {
        return null;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    const videoId =
        publishedId ??
        (parsed.hostname === "youtu.be"
            ? segments[0]
            : (parsed.searchParams.get("v") ??
              (segments[0] === "shorts" ||
              segments[0] === "embed" ||
              segments[0] === "v"
                  ? segments[1]
                  : null)));
    return videoId && /^[A-Za-z0-9_-]+$/.test(videoId) ? videoId : null;
}

export function youtubeMediaFromUrl(
    value: string | null,
    details: YouTubeMediaDetails = {},
): YouTubeMedia | null {
    const url = value && URL.parse(value);
    if (!url) {
        return null;
    }
    const videoId = youtubeVideoId(url, details.videoId);
    if (!videoId) {
        return null;
    }

    return {
        provider: "youtube",
        type: url.pathname.startsWith("/shorts/") ? "short" : "video",
        embedUrl: `https://www.youtube.com/embed/${videoId}`,
        thumbnailUrl:
            details.thumbnailUrl ??
            `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        viewCount: details.viewCount ?? null,
    };
}

export const UNAVAILABLE_YOUTUBE: YouTubeStatus = {
    available: false,
    connected: false,
    channelTitle: null,
    lastSyncAt: null,
    nextSyncAt: null,
    feedCount: 0,
    error: null,
};

export function youtubeChannelFeedUrl(channelId: string): string {
    return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

// A channel page with an ID already identifies its Atom feed. Handles and
// named pages need discovery via the publisher's alternate link.
export function resolveYouTubeFeed(input: string | URL): string | null {
    const url = typeof input === "string" ? new URL(input) : input;
    if (!isYouTubeHost(url)) {
        return null;
    }
    if (url.pathname === "/feeds/videos.xml") {
        const id = url.searchParams.get("channel_id");
        return id ? youtubeChannelFeedUrl(id) : null;
    }
    const [, section, id] = url.pathname.split("/");
    return section === "channel" && id && YOUTUBE_CHANNEL_ID.test(id)
        ? youtubeChannelFeedUrl(id)
        : null;
}
