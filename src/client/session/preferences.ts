import type { ReadingMode } from "../../shared/types.js";
import { storageArea, storeItem } from "../platform/browser-storage.js";
import { createStore } from "../platform/store.js";
import {
    type ColorPalette,
    DEFAULT_COLOR_PALETTE,
} from "../ui/color-palettes.js";

export type Theme = "auto" | "dark" | "light";
export type ResolvedTheme = Exclude<Theme, "auto">;
export type ColorPalettes = Record<ResolvedTheme, ColorPalette>;
export type ArticleFilter = "unread" | "all";

const DEFAULT_THEME = "auto" as const;
const STARTUP_APPEARANCE_KEY = "feedfold-startup-appearance";

export const ARTICLE_FONT_MIN = 16;
export const ARTICLE_FONT_MAX = 23;
const ARTICLE_FONT_DEFAULT = 18;

function clampArticleFontSize(size: number) {
    if (!Number.isFinite(size)) {
        return ARTICLE_FONT_DEFAULT;
    }
    return Math.min(ARTICLE_FONT_MAX, Math.max(ARTICLE_FONT_MIN, size));
}

function storedValue<T extends string | null>(
    storage: Storage | null,
    key: string,
    fallback: T,
): T {
    const value = storage?.getItem(key);
    return (value as T | null) ?? fallback;
}

function accountStorageKey(userId: string, setting: string): string {
    return `feedfold-account-${userId}-${setting}`;
}

export function clearReaderPreferences(userId: string): void {
    storageArea("localStorage")?.removeItem(STARTUP_APPEARANCE_KEY);
    for (const setting of [
        "reading-progress",
        "reading-mode",
        "article-filter-magazine",
        "article-filter-grouped",
        "theme",
        "color-palette-light",
        "color-palette-dark",
        "article-font-size",
        "show-unread-counts",
        "desktop-sidebar-collapsed",
        "recent-destinations",
    ]) {
        storageArea("localStorage")?.removeItem(
            accountStorageKey(userId, setting),
        );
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
    const saved = storageArea("localStorage")?.getItem(STARTUP_APPEARANCE_KEY);
    const { theme, colorPalettes } = saved
        ? (JSON.parse(saved) as { theme: Theme; colorPalettes: ColorPalettes })
        : {
              theme: DEFAULT_THEME,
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
    storeItem(
        storageArea("localStorage"),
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
    atEnd?: boolean;
}

function createReadingProgress(storage: Storage | null, key: string) {
    const read = (): ReadingPosition[] =>
        JSON.parse(storage?.getItem(key) ?? "[]");
    return {
        get(id: number): ReadingPosition | undefined {
            const resume = window.history.state?.[key];
            return resume?.id === id
                ? resume
                : read().find((item) => item.id === id);
        },
        resumeAfterUpdate(position: ReadingPosition | null) {
            window.history.replaceState(
                { ...window.history.state, [key]: position },
                "",
            );
        },
        save(id: number, position: Omit<ReadingPosition, "id"> | null) {
            const recent = read().filter((item) => item.id !== id);
            if (position) {
                recent.unshift({ id, ...position });
            }
            storeItem(storage, key, JSON.stringify(recent.slice(0, 100)));
        },
    };
}

interface ReaderPreferencesState {
    progress: ReturnType<typeof createReadingProgress>;
    readingMode: ReadingMode;
    articleFilters: Record<ReadingMode, ArticleFilter | null>;
    theme: Theme;
    colorPalettes: ColorPalettes;
    articleFontSize: number;
    showUnreadCounts: boolean;
    desktopSidebarCollapsed: boolean;
    recentDestinations: string[];
    rememberDestination: (key: string) => void;
    setShowUnreadCounts: (show: boolean) => void;
    setReadingMode: (mode: ReadingMode) => void;
    setArticleFilter: (filter: ArticleFilter) => void;
    setTheme: (theme: Theme) => void;
    setColorPalette: (mode: ResolvedTheme, palette: ColorPalette) => void;
    setArticleFontSize: (
        size: number | ((current: number) => number),
    ) => number;
    toggleDesktopSidebar: () => void;
}

function storedReadingMode(
    userId: string,
    storage: Storage | null,
): ReadingMode {
    const key = accountStorageKey(userId, "reading-mode");
    const mode = storage?.getItem(key);
    if (mode === "grouped") {
        return mode;
    }
    if (mode === "expanded") {
        storeItem(storage, key, "magazine");
    }
    return "magazine";
}

function storedArticleFilter(
    userId: string,
    storage: Storage | null,
    mode: ReadingMode,
) {
    return storedValue<ArticleFilter | null>(
        storage,
        accountStorageKey(userId, `article-filter-${mode}`),
        mode === "grouped" ? "all" : null,
    );
}

export function startupReadingOptions(userId: string) {
    const storage = storageArea("localStorage");
    const mode = storedReadingMode(userId, storage);
    const filter = storedArticleFilter(userId, storage, mode) ?? "unread";
    return { mode, filter };
}

function storedPreferences(userId: string, storage: Storage | null) {
    const storedFontSize = storage?.getItem(
        accountStorageKey(userId, "article-font-size"),
    );
    const fontSize =
        storedFontSize == null ? ARTICLE_FONT_DEFAULT : Number(storedFontSize);
    return {
        readingMode: storedReadingMode(userId, storage),
        articleFilters: {
            magazine: storedArticleFilter(userId, storage, "magazine"),
            grouped: storedArticleFilter(userId, storage, "grouped"),
        },
        theme: storedValue<Theme>(
            storage,
            accountStorageKey(userId, "theme"),
            DEFAULT_THEME,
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
            storage?.getItem(
                accountStorageKey(userId, "show-unread-counts"),
            ) === "true",
        articleFontSize: clampArticleFontSize(fontSize),
        recentDestinations:
            storage
                ?.getItem(accountStorageKey(userId, "recent-destinations"))
                ?.split(",")
                .filter(Boolean) ?? [],
        desktopSidebarCollapsed:
            storage?.getItem(
                accountStorageKey(userId, "desktop-sidebar-collapsed"),
            ) === "true",
    };
}

function preferenceValues(
    state: ReaderPreferencesState,
): Record<string, string | boolean | number | null> {
    return {
        "reading-mode": state.readingMode,
        "article-filter-magazine": state.articleFilters.magazine,
        "article-filter-grouped": state.articleFilters.grouped,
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
    onSaveFailed?: () => void,
) {
    const storage = storageArea("localStorage");
    storage?.removeItem(accountStorageKey(userId, "article-filter-expanded"));
    const store = createStore<ReaderPreferencesState>((set) => ({
        ...storedPreferences(userId, storage),
        progress: createReadingProgress(
            storage,
            accountStorageKey(userId, "reading-progress"),
        ),
        setShowUnreadCounts: (showUnreadCounts) => set({ showUnreadCounts }),
        setReadingMode: (readingMode) => set({ readingMode }),
        setArticleFilter: (filter) =>
            set(({ articleFilters, readingMode }) => ({
                articleFilters: { ...articleFilters, [readingMode]: filter },
            })),
        setTheme: (theme) => set({ theme }),
        setColorPalette: (mode, palette) =>
            set((state) => ({
                colorPalettes: { ...state.colorPalettes, [mode]: palette },
            })),
        setArticleFontSize: (size) => {
            const articleFontSize = clampArticleFontSize(
                typeof size === "function"
                    ? size(store.getState().articleFontSize)
                    : size,
            );
            set({ articleFontSize });
            return articleFontSize;
        },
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
            if (value !== null && value !== previous[setting]) {
                const saved = storeItem(
                    storage,
                    accountStorageKey(userId, setting),
                    String(value),
                );
                if (!saved) {
                    onSaveFailed?.();
                }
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
    storage = storageArea("localStorage"),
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
