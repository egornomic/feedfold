import {
    createContext,
    type ReactNode,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useState,
} from "react";
import { toast } from "sonner";
import { assert } from "../../shared/assert";
import type { FeedFilters } from "../features/feeds/feed-filters";
import { useStore } from "../platform/store.js";
import { createInterfaceStore } from "./interface";
import {
    applyReaderAppearance,
    createReaderPreferencesStore,
} from "./preferences";

type ListFilters = { feeds: FeedFilters; rules: string };
type ListVisit<T> = {
    current?: { entry: string; value: T; count: number | undefined };
};
type SessionStores = {
    interface: ReturnType<typeof createInterfaceStore>;
    preferences: ReturnType<typeof createReaderPreferencesStore>;
    lists: { [K in keyof ListFilters]: ListVisit<ListFilters[K]> };
};

const SessionStateContext = createContext<SessionStores | null>(null);

// Mounted inside the account-keyed shell: sign-out or account changes discard transient state.
export function SessionStateProvider({
    userId,
    children,
}: {
    userId: string;
    children: ReactNode;
}) {
    const [stores] = useState(() => ({
        lists: { feeds: {}, rules: {} },
        interface: createInterfaceStore(),
        preferences: createReaderPreferencesStore(userId, () => {
            toast(
                "Could not save your preferences. Changes apply only in this tab.",
                { id: "preferences" },
            );
        }),
    }));
    useEffect(() => stores.preferences.followChanges(), [stores]);
    return (
        <SessionStateContext value={stores}>
            <ReaderAppearance />
            {children}
        </SessionStateContext>
    );
}

function useSessionStores() {
    const stores = useContext(SessionStateContext);
    assert(stores, "Session state requires a signed-in account");
    return stores;
}

export function useInterfaceState<T>(
    selector: (state: ReturnType<SessionStores["interface"]["getState"]>) => T,
) {
    return useStore(useSessionStores().interface, selector);
}

// Keep searches in this account's tab. History gets only an entry identifier.
export function useListFilters<K extends keyof ListFilters>(
    page: K,
    initial: ListFilters[K],
    count: number | undefined,
) {
    const visit: ListVisit<ListFilters[K]> = useSessionStores().lists[page];
    const entry = useId();
    const [value, setValue] = useState(() => {
        const saved = visit.current;
        return saved &&
            saved.entry === window.history.state?.listEntry &&
            saved.count === count
            ? saved.value
            : initial;
    });
    if (count === 0 && value !== initial) {
        setValue(initial);
    }
    useLayoutEffect(() => {
        const { history } = window;
        history.replaceState({ ...history.state, listEntry: entry }, "");
    }, [entry]);
    useLayoutEffect(() => {
        visit.current = { entry, value, count };
    }, [visit, entry, value, count]);
    return [value, setValue] as const;
}

export function useReaderPreferences<T>(
    selector: (
        state: ReturnType<SessionStores["preferences"]["getState"]>,
    ) => T,
) {
    return useStore(useSessionStores().preferences, selector);
}

function ReaderAppearance() {
    const theme = useReaderPreferences((state) => state.theme);
    const colorPalettes = useReaderPreferences((state) => state.colorPalettes);
    const articleFontSize = useReaderPreferences(
        (state) => state.articleFontSize,
    );

    useLayoutEffect(
        () => applyReaderAppearance(theme, colorPalettes),
        [theme, colorPalettes],
    );

    useLayoutEffect(() => {
        // Stored sizes are expressed in pixels at the standard 16px root size.
        document.documentElement.style.setProperty(
            "--article-font-size",
            `${articleFontSize / 16}rem`,
        );
    }, [articleFontSize]);

    return null;
}
