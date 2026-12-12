import { useSyncExternalStore } from "react";

type Update<T> = Partial<T> | ((state: T) => Partial<T>);

export function createStore<T>(
    initialize: (set: (update: Update<T>) => void) => T,
) {
    const listeners = new Set<(value: T) => void>();
    function setState(update: Update<T>) {
        state = {
            ...state,
            ...(typeof update === "function" ? update(state) : update),
        };
        for (const listener of listeners) {
            listener(state);
        }
    }
    let state = initialize(setState);
    return {
        getState: () => state,
        setState,
        subscribe(listener: (value: T) => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

export function useStore<T, U>(
    store: ReturnType<typeof createStore<T>>,
    select: (state: T) => U,
) {
    return useSyncExternalStore(store.subscribe, () =>
        select(store.getState()),
    );
}
