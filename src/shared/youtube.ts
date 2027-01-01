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

const YOUTUBE_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "youtu.be",
]);

export function youtubeVideoId(
    parsed: URL,
    publishedId?: string | null,
): string | null {
    if (!YOUTUBE_HOSTS.has(parsed.hostname)) {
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

export function youtubeFeedChannelId(input: string | URL): string | null {
    const url = typeof input === "string" ? new URL(input) : input;
    if (
        (url.hostname === "www.youtube.com" ||
            url.hostname === "youtube.com") &&
        url.pathname === "/feeds/videos.xml"
    ) {
        return url.searchParams.get("channel_id") || null;
    }
    return null;
}
