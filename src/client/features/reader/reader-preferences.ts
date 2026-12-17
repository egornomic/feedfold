import type { ReadingMode } from "../../../shared/types.js";
import { createStore } from "../../app/store.js";
import {
    type ColorPalette,
    DEFAULT_COLOR_PALETTE,
} from "../../ui/color-palettes.js";

export type Theme = "auto" | "dark" | "light";
export type ResolvedTheme = Exclude<Theme, "auto">;
export type ColorPalettes = Record<ResolvedTheme, ColorPalette>;

const STARTUP_APPEARANCE_KEY = "feedfold-startup-appearance";

export const ARTICLE_FONT_MIN = 16;
export const ARTICLE_FONT_MAX = 23;
const ARTICLE_FONT_DEFAULT = 18;

function storedValue<T extends string>(
    storage: Storage,
    key: string,
    fallback: T,
): T {
    const value = storage.getItem(key);
    return (value as T | null) ?? fallback;
}

function accountStorageKey(userId: string, setting: string): string {
    return `feedfold-account-${userId}-${setting}`;
}

export function clearReaderPreferences(userId: string): void {
    window.localStorage.removeItem(STARTUP_APPEARANCE_KEY);
    for (const setting of [
        "reading-progress",
        "reading-mode",
        "theme",
        "color-palette-light",
        "color-palette-dark",
        "article-font-size",
        "show-unread-counts",
        "desktop-sidebar-collapsed",
        "recent-destinations",
    ]) {
        window.localStorage.removeItem(accountStorageKey(userId, setting));
    }
}

export function resolveAppearance(
    theme: Theme,
    palettes: ColorPalettes,
    prefersLight: boolean,
) {
    const mode = theme === "auto" ? (prefersLight ? "light" : "dark") : theme;
    return { mode, palette: palettes[mode] };
}

export function restoreStartupAppearance() {
    const saved = window.localStorage.getItem(STARTUP_APPEARANCE_KEY);
    const { theme, colorPalettes } = saved
        ? (JSON.parse(saved) as { theme: Theme; colorPalettes: ColorPalettes })
        : {
              theme: "dark" as const,
              colorPalettes: {
                  light: DEFAULT_COLOR_PALETTE,
                  dark: DEFAULT_COLOR_PALETTE,
              },
          };
    return applyReaderAppearance(theme, colorPalettes);
}

export function applyReaderAppearance(
    theme: Theme,
    colorPalettes: ColorPalettes,
) {
    window.localStorage.setItem(
        STARTUP_APPEARANCE_KEY,
        JSON.stringify({ theme, colorPalettes }),
    );
    const colorScheme = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
        const appearance = resolveAppearance(
            theme,
            colorPalettes,
            colorScheme.matches,
        );
        document.documentElement.dataset.theme = appearance.mode;
        document.documentElement.dataset.palette = appearance.palette;
        document
            .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
            ?.setAttribute(
                "content",
                getComputedStyle(document.body).backgroundColor,
            );
    };
    apply();
    if (theme !== "auto") {
        return;
    }
    colorScheme.addEventListener("change", apply);
    return () => colorScheme.removeEventListener("change", apply);
}

interface ReadingPosition {
    id: number;
    full: boolean;
    block: number;
    offset: number;
}

function createReadingProgress(storage: Storage, key: string) {
    const read = (): ReadingPosition[] =>
        JSON.parse(storage.getItem(key) ?? "[]");
    return {
        get: (id: number) => read().find((item) => item.id === id),
        save(id: number, position: Omit<ReadingPosition, "id"> | null) {
            const recent = read().filter((item) => item.id !== id);
            if (position) {
                recent.unshift({ id, ...position });
            }
            storage.setItem(key, JSON.stringify(recent.slice(0, 100)));
        },
    };
}

interface ReaderPreferencesState {
    progress: ReturnType<typeof createReadingProgress>;
    readingMode: ReadingMode;
    theme: Theme;
    colorPalettes: ColorPalettes;
    articleFontSize: number;
    showUnreadCounts: boolean;
    desktopSidebarCollapsed: boolean;
    recentDestinations: string[];
    rememberDestination: (key: string) => void;
    setShowUnreadCounts: (show: boolean) => void;
    setReadingMode: (mode: ReadingMode) => void;
    setTheme: (theme: Theme) => void;
    setColorPalette: (mode: ResolvedTheme, palette: ColorPalette) => void;
    setArticleFontSize: (size: number | ((current: number) => number)) => void;
    toggleDesktopSidebar: () => void;
}

export function storedReadingMode(userId: string, storage: Storage) {
    return storedValue<ReadingMode>(
        storage,
        accountStorageKey(userId, "reading-mode"),
        "magazine",
    );
}

function storedPreferences(userId: string, storage: Storage) {
    const storedFontSize = storage.getItem(
        accountStorageKey(userId, "article-font-size"),
    );
    const fontSize =
        storedFontSize === null ? ARTICLE_FONT_DEFAULT : Number(storedFontSize);
    return {
        readingMode: storedReadingMode(userId, storage),
        theme: storedValue<Theme>(
            storage,
            accountStorageKey(userId, "theme"),
            "dark",
        ),
        colorPalettes: {
            light: storedValue<ColorPalette>(
                storage,
                accountStorageKey(userId, "color-palette-light"),
                DEFAULT_COLOR_PALETTE,
            ),
            dark: storedValue<ColorPalette>(
                storage,
                accountStorageKey(userId, "color-palette-dark"),
                DEFAULT_COLOR_PALETTE,
            ),
        },
        showUnreadCounts:
            storage.getItem(accountStorageKey(userId, "show-unread-counts")) !==
            "false",
        articleFontSize: Math.min(
            ARTICLE_FONT_MAX,
            Math.max(
                ARTICLE_FONT_MIN,
                Number.isFinite(fontSize) ? fontSize : ARTICLE_FONT_DEFAULT,
            ),
        ),
        recentDestinations:
            storage
                .getItem(accountStorageKey(userId, "recent-destinations"))
                ?.split(",")
                .filter(Boolean) ?? [],
        desktopSidebarCollapsed:
            storage.getItem(
                accountStorageKey(userId, "desktop-sidebar-collapsed"),
            ) === "true",
    };
}

function preferenceValues(
    state: ReaderPreferencesState,
): Record<string, string | boolean | number> {
    return {
        "reading-mode": state.readingMode,
        theme: state.theme,
        "color-palette-light": state.colorPalettes.light,
        "color-palette-dark": state.colorPalettes.dark,
        "article-font-size": state.articleFontSize,
        "show-unread-counts": state.showUnreadCounts,
        "recent-destinations": state.recentDestinations.join(","),
        "desktop-sidebar-collapsed": state.desktopSidebarCollapsed,
    };
}

export function createReaderPreferencesStore(
    userId: string,
    storage = window.localStorage,
) {
    const store = createStore<ReaderPreferencesState>((set) => ({
        ...storedPreferences(userId, storage),
        progress: createReadingProgress(
            storage,
            accountStorageKey(userId, "reading-progress"),
        ),
        setShowUnreadCounts: (showUnreadCounts) => set({ showUnreadCounts }),
        setReadingMode: (readingMode) => set({ readingMode }),
        setTheme: (theme) => set({ theme }),
        setColorPalette: (mode, palette) =>
            set((state) => ({
                colorPalettes: { ...state.colorPalettes, [mode]: palette },
            })),
        setArticleFontSize: (size) =>
            set((state) => ({
                articleFontSize:
                    typeof size === "function"
                        ? size(state.articleFontSize)
                        : size,
            })),
        rememberDestination: (key) =>
            set(({ recentDestinations }) => ({
                recentDestinations: [
                    key,
                    ...recentDestinations.filter((item) => item !== key),
                ].slice(0, 5),
            })),
        toggleDesktopSidebar: () =>
            set((state) => ({
                desktopSidebarCollapsed: !state.desktopSidebarCollapsed,
            })),
    }));

    // A second tab may still be saving its preferences. Leave unrelated keys alone.
    let previous = preferenceValues(store.getState());
    store.subscribe((state) => {
        const values = preferenceValues(state);
        for (const [setting, value] of Object.entries(values)) {
            if (value !== previous[setting]) {
                storage.setItem(
                    accountStorageKey(userId, setting),
                    String(value),
                );
            }
        }
        previous = values;
    });
    return store;
}

/** Applies the choices another tab saves for the account, so neither tab overwrites the other's. */
export function followReaderPreferences(
    store: ReturnType<typeof createReaderPreferencesStore>,
    userId: string,
    storage = window.localStorage,
) {
    const sync = (event: StorageEvent) => {
        if (
            event.storageArea === storage &&
            event.key?.startsWith(accountStorageKey(userId, ""))
        ) {
            store.setState(storedPreferences(userId, storage));
        }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
}
