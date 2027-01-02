import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/api.js";

export function useYouTube(enabled = true) {
    const status = useQuery({
        queryKey: ["youtube"],
        enabled,
        queryFn: ({ signal }) => api.youtubeStatus(signal),
    });

    async function connect(filterShorts: boolean) {
        const { url } = await api.connectYouTube(filterShorts);
        window.location.assign(url);
    }

    return { status, connect, disconnect: api.disconnectYouTube };
}
