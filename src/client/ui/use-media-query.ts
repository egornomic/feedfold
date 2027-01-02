import { useMemo, useSyncExternalStore } from "react";

export function useMediaQuery(query: string) {
    const media = useMemo(() => {
        const list = window.matchMedia(query);
        return {
            matches: () => list.matches,
            subscribe(onChange: () => void) {
                list.addEventListener("change", onChange);
                return () => list.removeEventListener("change", onChange);
            },
        };
    }, [query]);
    return useSyncExternalStore(media.subscribe, media.matches);
}
