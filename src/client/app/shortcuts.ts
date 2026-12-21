import { useEffect, useRef } from "react";
import { toast as showToast } from "sonner";
import type { BootstrapData, ReadingMode } from "../../shared/types";
import type { useArticleActions } from "../features/reader/article-actions";
import type { ArticleEnrichmentController } from "../features/reader/article-enrichment";
import type { ArticleQueueController } from "../features/reader/article-queue";
import {
    ARTICLE_FONT_MAX,
    ARTICLE_FONT_MIN,
} from "../features/reader/reader-preferences";
import { readingViews } from "../features/reader/reading-views";
import type { AppRouteController, SelectScope } from "./route";
import { useInterfaceState, useReaderPreferences } from "./session-state";

interface AppShortcuts {
    bootstrap: BootstrapData | null;
    drawerOpen: boolean;
    route: AppRouteController;
    queue: ArticleQueueController;
    articleActions: ReturnType<typeof useArticleActions>;
    articleEnrichment: ArticleEnrichmentController;
    selectScope: SelectScope;
    navigateTo: AppRouteController["navigateToView"];
    refresh: (feedId?: number, forceAll?: boolean) => Promise<void>;
    scrollArticlePage: (direction: 1 | -1) => boolean;
    changeReadingMode: (mode: ReadingMode) => void;
}

export function useAppShortcuts({
    bootstrap,
    drawerOpen,
    route,
    queue,
    articleActions,
    articleEnrichment,
    selectScope,
    navigateTo,
    refresh,
    scrollArticlePage,
    changeReadingMode,
}: AppShortcuts) {
    const managementRequest = useInterfaceState(
        (state) => state.managementRequest,
    );
    const jumpOpen = useInterfaceState((state) => state.jumpOpen);
    const setJumpOpen = useInterfaceState((state) => state.setJumpOpen);
    const shortcutHelpOpen = useInterfaceState(
        (state) => state.shortcutHelpOpen,
    );
    const setShortcutHelpOpen = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
    const articleFontSize = useReaderPreferences(
        (state) => state.articleFontSize,
    );
    const setArticleFontSize = useReaderPreferences(
        (state) => state.setArticleFontSize,
    );
    const setArticleFilter = useReaderPreferences(
        (state) => state.setArticleFilter,
    );
    const sequence = useRef<{ startedAt: number } | null>(null);
    useEffect(() => {
        const handleKey = (event: KeyboardEvent) => {
            if (
                event.defaultPrevented ||
                managementRequest ||
                shortcutHelpOpen ||
                jumpOpen
            ) {
                return;
            }
            if (
                (event.metaKey || event.ctrlKey) &&
                !event.shiftKey &&
                !event.altKey &&
                event.key.toLowerCase() === "k" &&
                bootstrap &&
                !document.querySelector(
                    '[role="dialog"]:not(.sidebar), [role="menu"]',
                )
            ) {
                event.preventDefault();
                sequence.current = null;
                setJumpOpen(true);
                return;
            }
            if (drawerOpen) {
                return;
            }
            if (event.key === "Escape") {
                if (!event.repeat && route.routedArticleId !== null) {
                    articleActions.returnToQueue(true);
                }
                return;
            }
            if (!bootstrap?.settings.singleKeyShortcuts) {
                return;
            }
            const target = event.target;
            if (
                target instanceof HTMLElement &&
                (target.isContentEditable ||
                    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
            ) {
                return;
            }
            if (event.metaKey || event.ctrlKey || event.altKey) {
                return;
            }

            const key = event.key.toLowerCase();
            if (
                sequence.current &&
                Date.now() - sequence.current.startedAt < 1200
            ) {
                sequence.current = null;
                const openFilter = (filter: "unread" | "all") => {
                    setArticleFilter(filter);
                    selectScope(null, null, filter);
                };
                const destinations: Record<string, () => void> = {
                    u: () => openFilter("unread"),
                    s: () => selectScope(null, null, "saved"),
                    a: () => openFilter("all"),
                    f: () => navigateTo("feeds"),
                    r: () => navigateTo("rules"),
                    ",": () => navigateTo("settings"),
                };
                if (destinations[key]) {
                    event.preventDefault();
                    destinations[key]();
                }
                return;
            }

            if (key === "g") {
                sequence.current = { startedAt: Date.now() };
                return;
            }
            if (
                queue.loading ||
                (route.pending && route.current().kind !== "article")
            ) {
                return;
            }
            if (key === "r" && !bootstrap.capabilities.manualRefresh) {
                return;
            }
            if (event.shiftKey && key === "r") {
                event.preventDefault();
                void refresh(undefined, true);
                return;
            }
            if (key === " ") {
                if (
                    target instanceof Element &&
                    target.closest(
                        'button, a[href], summary, [role="button"], ' +
                            '[role="checkbox"], [role="menuitem"], ' +
                            '[role="option"], [role="radio"], ' +
                            '[role="switch"], [role="tab"]',
                    )
                ) {
                    return;
                }
                if (scrollArticlePage(event.shiftKey ? -1 : 1)) {
                    event.preventDefault();
                }
                return;
            }

            const view = readingViews.find((item) => item.shortcut === key);
            if (view) {
                event.preventDefault();
                changeReadingMode(view.mode);
                return;
            }

            const activeArticle = queue.activeArticle;
            const actions: Record<string, () => void> = {
                j: () => void articleActions.moveArticle(1, true),
                k: () => void articleActions.moveArticle(-1, true),
                arrowright: () => void articleActions.moveArticle(1, true),
                arrowleft: () => void articleActions.moveArticle(-1, true),
                u: () =>
                    activeArticle &&
                    articleActions.toggleRead(activeArticle, true),
                s: () =>
                    activeArticle &&
                    articleActions.toggleSave(activeArticle, true),
                c: () => void articleActions.copyArticleUrl(activeArticle),
                o: () => articleActions.openArticleSource(activeArticle),
                w: () => {
                    if (
                        activeArticle &&
                        (queue.readingMode === "expanded" ||
                            route.routedArticleId)
                    ) {
                        void articleEnrichment.toggleFullContent(activeArticle);
                    }
                },
                m: () => {
                    if (
                        activeArticle &&
                        (queue.readingMode === "expanded" ||
                            route.routedArticleId)
                    ) {
                        articleEnrichment.toggleArticleSummary(activeArticle);
                    }
                },
                t: () => {
                    if (
                        activeArticle &&
                        (queue.readingMode === "expanded" ||
                            route.routedArticleId)
                    ) {
                        articleEnrichment.toggleArticleTranslation(
                            activeArticle,
                        );
                    }
                },
                r: () => void refresh(),
                "[": () => {
                    const next = Math.max(
                        ARTICLE_FONT_MIN,
                        articleFontSize - 1,
                    );
                    setArticleFontSize(next);
                    showToast(`Article text size set to ${next}px`);
                },
                "]": () => {
                    const next = Math.min(
                        ARTICLE_FONT_MAX,
                        articleFontSize + 1,
                    );
                    setArticleFontSize(next);
                    showToast(`Article text size set to ${next}px`);
                },
                "?": () => setShortcutHelpOpen(true),
            };
            if (actions[key]) {
                event.preventDefault();
                actions[key]();
            }
        };

        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, [
        articleActions,
        articleEnrichment,
        bootstrap,
        jumpOpen,
        setJumpOpen,
        changeReadingMode,
        drawerOpen,
        managementRequest,
        navigateTo,
        articleFontSize,
        setArticleFilter,
        setArticleFontSize,
        queue.activeArticle,
        queue.loading,
        queue.readingMode,
        refresh,
        route,
        scrollArticlePage,
        selectScope,
        shortcutHelpOpen,
        setShortcutHelpOpen,
    ]);
}
