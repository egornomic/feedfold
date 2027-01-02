export interface YouTubeSyncStatus {
    available: boolean;
    connected: boolean;
    channelTitle: string | null;
    lastSyncAt: string | null;
    nextSyncAt: string | null;
    feedCount: number;
    error: string | null;
}

export const YOUTUBE_SYNC_UNAVAILABLE: YouTubeSyncStatus = {
    available: false,
    connected: false,
    channelTitle: null,
    lastSyncAt: null,
    nextSyncAt: null,
    feedCount: 0,
    error: null,
};

const connectionResults = ["connected", "cancelled", "failed"] as const;
export type YouTubeConnectionResult = (typeof connectionResults)[number];

export function youtubeConnectionResult(search: string) {
    const result = new URLSearchParams(search).get("youtube");
    return connectionResults.find((value) => value === result) ?? null;
}
