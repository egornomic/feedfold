import { useQuery } from "@tanstack/react-query";
import type { YouTubeStatus } from "../../../shared/youtube.js";
import { httpRequest } from "../../api/http-request.js";
import { isDesktopApp } from "../../platform/desktop.js";

export function useYouTube(userId: string, enabled = true) {
    const headers = { "X-Feedfold-Account": userId };
    const status = useQuery({
        queryKey: ["youtube", userId],
        enabled:
            enabled &&
            !isDesktopApp() &&
            import.meta.env.VITE_FEEDFOLD_DEMO !== "true",
        queryFn: ({ signal }) =>
            httpRequest<YouTubeStatus>("/api/youtube", { headers, signal }),
    });

    async function connect(filterShorts: boolean) {
        const { url } = await httpRequest<{ url: string }>(
            "/api/youtube/connect",
            {
                method: "POST",
                headers,
                body: JSON.stringify({ filterShorts }),
            },
        );
        window.location.assign(url);
    }

    function disconnect(removeFeeds: boolean) {
        return httpRequest<void>("/api/youtube", {
            method: "DELETE",
            headers,
            body: JSON.stringify({ removeFeeds }),
        });
    }

    return { status, connect, disconnect };
}
