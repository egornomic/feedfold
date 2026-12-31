export interface YouTubeStatus {
    available: boolean;
    connected: boolean;
    channelTitle: string | null;
    lastSyncAt: string | null;
    nextSyncAt: string | null;
    feedCount: number;
    error: string | null;
}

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
