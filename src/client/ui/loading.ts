import { queryOptions } from "@tanstack/react-query";
import {
    type FocusEvent,
    type PointerEvent,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";

// Preload and render the same module as soon as it arrives, without a second
// loading state while the session or dialog is already pending.
export function screenQuery<T>(name: string, load: () => Promise<T>) {
    return queryOptions({
        queryKey: ["screen", name],
        queryFn: load,
        staleTime: Infinity,
        retry: false,
    });
}

// Use one timer for the entire list. Crossing a row or scrolling by touch
// should not start a download for each item.
export function usePreloadOnIntent() {
    const timer = useRef<number | undefined>(undefined);
    const cancel = useCallback(() => window.clearTimeout(timer.current), []);
    useEffect(() => cancel, [cancel]);
    return useCallback(
        (preload: () => void) => {
            const schedule = (button: HTMLButtonElement) => {
                cancel();
                timer.current = window.setTimeout(() => {
                    if (button.isConnected) {
                        preload();
                    }
                }, 85);
            };
            return {
                onPointerEnter(event: PointerEvent<HTMLButtonElement>) {
                    if (event.pointerType === "mouse" && !event.buttons) {
                        schedule(event.currentTarget);
                    }
                },
                onPointerLeave: cancel,
                onPointerDown: cancel,
                onFocus(event: FocusEvent<HTMLButtonElement>) {
                    if (event.currentTarget.matches(":focus-visible")) {
                        schedule(event.currentTarget);
                    }
                },
                onBlur: cancel,
            };
        },
        [cancel],
    );
}

export function useDelayedPending(
    pending: boolean,
    key: string | number | null,
) {
    const [revealed, setRevealed] = useState<{ key: typeof key } | null>(null);

    useEffect(() => {
        setRevealed(null);
        if (!pending) {
            return;
        }
        const timer = window.setTimeout(() => setRevealed({ key }), 300);
        return () => window.clearTimeout(timer);
    }, [key, pending]);

    return pending && revealed !== null && revealed.key === key;
}
