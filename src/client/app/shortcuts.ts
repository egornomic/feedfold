import { useEffect, useRef } from "react";
import { toast as showToast } from "sonner";
import { ALL_FEEDS } from "../../shared/app-routes";
import type { BootstrapData } from "../../shared/types";
import type { useArticleActions } from "../features/reader/article-actions";
import type { ArticleEnrichmentController } from "../features/reader/article-enrichment";
import type { ArticleQueueController } from "../features/reader/article-queue";
import type { ReaderNavigation } from "../features/reader/navigation";
import { readingViews } from "../library/reading-views";
import { useInterfaceState, useReaderPreferences } from "../session/provider";

interface AppShortcuts {
    bootstrap: BootstrapData | null;
    drawerOpen: boolean;
    route: ReaderNavigation;
    queue: ArticleQueueController;
    articleActions: ReturnType<typeof useArticleActions>;
    articleEnrichment: ArticleEnrichmentController;
    refresh: (feedId?: number, forceAll?: boolean) => Promise<void>;
    scrollArticlePage: (direction: 1 | -1) => boolean;
}

export function useAppShortcuts({
    bootstrap,
    drawerOpen,
    route,
    queue,
    articleActions,
    articleEnrichment,
    refresh,
    scrollArticlePage,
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
                    route.selectScope(ALL_FEEDS, filter);
                };
                const destinations: Record<string, () => void> = {
                    u: () => openFilter("unread"),
                    s: () => route.selectScope(ALL_FEEDS, "saved"),
                    a: () => openFilter("all"),
                    f: () => route.navigateToView("feeds"),
                    r: () => route.navigateToView("rules"),
                    ",": () => route.navigateToView("settings"),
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
                route.changeReadingMode(view.mode);
                return;
            }

            const activeArticle = queue.activeArticle;
            const adjustTextSize = (step: number) => {
                const next = setArticleFontSize((current) => current + step);
                showToast(`Article text size set to ${next}px`);
            };
            const actions: Record<string, () => void> = {
                j: () => {
                    if (!event.shiftKey || !event.repeat) {
                        void articleActions.moveArticle(
                            event.shiftKey ? "skip" : 1,
                            true,
                        );
                    }
                },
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
                    if (activeArticle) {
                        void articleEnrichment.toggleFullContent(activeArticle);
                    }
                },
                m: () => {
                    if (activeArticle) {
                        articleEnrichment.toggleArticleSummary(activeArticle);
                    }
                },
                t: () => {
                    if (activeArticle) {
                        articleEnrichment.toggleArticleTranslation(
                            activeArticle,
                        );
                    }
                },
                r: () => void refresh(),
                "[": () => adjustTextSize(-1),
                "]": () => adjustTextSize(1),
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
        drawerOpen,
        managementRequest,
        setArticleFilter,
        setArticleFontSize,
        queue.activeArticle,
        queue.loading,
        refresh,
        route,
        scrollArticlePage,
        shortcutHelpOpen,
        setShortcutHelpOpen,
    ]);
}
