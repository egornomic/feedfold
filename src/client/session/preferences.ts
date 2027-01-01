import type { ReadingMode } from "../../shared/types.js";
import { storageArea, storeItem } from "../platform/browser-storage.js";
import { createStore } from "../platform/store.js";
import {
    type ColorPalette,
    DEFAULT_COLOR_PALETTE,
} from "../ui/color-palettes.js";
import { createReadingProgress } from "./reading-positions.js";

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

function accountStorageKey(userId: string, setting: string): string {
    return `feedfold-account-${userId}-${setting}`;
}

export function clearReaderPreferences(userId: string): void {
    const storage = storageArea("localStorage");
    if (!storage) {
        return;
    }
    storage.removeItem(STARTUP_APPEARANCE_KEY);
    const settings = preferenceValues(storedPreferences(userId, storage));
    for (const setting of ["reading-progress", ...Object.keys(settings)]) {
        storage.removeItem(accountStorageKey(userId, setting));
    }
}

function resolveAppearance(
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

interface ReaderPreferences {
    readingMode: ReadingMode;
    articleFilters: Record<ReadingMode, ArticleFilter | null>;
    theme: Theme;
    colorPalettes: ColorPalettes;
    articleFontSize: number;
    showUnreadCounts: boolean;
    desktopSidebarCollapsed: boolean;
    recentDestinations: string[];
}

interface ReaderPreferencesState extends ReaderPreferences {
    progress: ReturnType<typeof createReadingProgress>;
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

function storedView(userId: string, storage: Storage | null) {
    const mode = storage?.getItem(accountStorageKey(userId, "reading-mode"));
    const readingMode: ReadingMode =
        mode === "grouped" ? "grouped" : "magazine";
    const filter = (mode: ReadingMode) =>
        storage?.getItem(
            accountStorageKey(userId, `article-filter-${mode}`),
        ) as ArticleFilter | null;
    const articleFilters = {
        magazine: filter("magazine") ?? null,
        grouped: filter("grouped") ?? "all",
    };
    return { readingMode, articleFilters };
}

export function startupReadingOptions(userId: string) {
    const { readingMode, articleFilters } = storedView(
        userId,
        storageArea("localStorage"),
    );
    return {
        mode: readingMode,
        filter: articleFilters[readingMode] ?? "unread",
    };
}

function storedPreferences(
    userId: string,
    storage: Storage | null,
): ReaderPreferences {
    const get = (setting: string) =>
        storage?.getItem(accountStorageKey(userId, setting));
    return {
        ...storedView(userId, storage),
        theme: (get("theme") as Theme | null) ?? DEFAULT_THEME,
        colorPalettes: {
            light:
                (get("color-palette-light") as ColorPalette | null) ??
                DEFAULT_COLOR_PALETTE,
            dark:
                (get("color-palette-dark") as ColorPalette | null) ??
                DEFAULT_COLOR_PALETTE,
        },
        showUnreadCounts: get("show-unread-counts") === "true",
        articleFontSize: clampArticleFontSize(
            Number(get("article-font-size") ?? ARTICLE_FONT_DEFAULT),
        ),
        recentDestinations:
            get("recent-destinations")?.split(",").filter(Boolean) ?? [],
        desktopSidebarCollapsed: get("desktop-sidebar-collapsed") === "true",
    };
}

function preferenceValues(
    state: ReaderPreferences,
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
    const modeKey = accountStorageKey(userId, "reading-mode");
    if (storage?.getItem(modeKey) === "expanded") {
        storeItem(storage, modeKey, "magazine");
    }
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

    function followChanges() {
        const prefix = accountStorageKey(userId, "");
        const sync = (event: StorageEvent) => {
            if (
                event.storageArea !== storage ||
                !event.key?.startsWith(prefix)
            ) {
                return;
            }
            if (!Object.hasOwn(previous, event.key.slice(prefix.length))) {
                return;
            }
            // A change from another tab is already saved. Writing it again
            // would restore defaults after that tab deleted the account.
            const next = storedPreferences(userId, storage);
            previous = preferenceValues(next);
            store.setState(next);
        };
        window.addEventListener("storage", sync);
        return () => window.removeEventListener("storage", sync);
    }

    return { ...store, followChanges };
}
