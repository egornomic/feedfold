import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { toast } from "sonner";
import { ALL_FEEDS } from "../../shared/app-routes";
import type { BootstrapData } from "../../shared/types";
import { useRefreshFeeds } from "../features/feeds/refresh";
import {
    goToShortcuts,
    readerShortcuts,
    readingViews,
} from "../features/navigation/shortcuts";
import type { ArticleActions } from "../features/reader/article-actions";
import type { ArticleEnrichmentController } from "../features/reader/article-enrichment";
import type { ArticleQueueController } from "../features/reader/article-queue";
import { scrollArticlePage } from "../features/reader/interaction/reading-progress";
import type { ReaderNavigation } from "../features/reader/navigation";
import { useInterfaceState, useReaderPreferences } from "../session/provider";

interface AppShortcuts {
    bootstrap: BootstrapData | null;
    drawerOpen: boolean;
    route: ReaderNavigation;
    queue: ArticleQueueController;
    articleActions: ArticleActions;
    articleEnrichment: ArticleEnrichmentController;
    readingWorkspaceRef: RefObject<HTMLDivElement | null>;
}

export function useAppShortcuts({
    bootstrap,
    drawerOpen,
    route,
    queue,
    articleActions,
    articleEnrichment,
    readingWorkspaceRef,
}: AppShortcuts) {
    const refresh = useRefreshFeeds();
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
    const handleKey = useEffectEvent((event: KeyboardEvent) => {
        if (
            event.defaultPrevented ||
            managementRequest ||
            shortcutHelpOpen ||
            jumpOpen ||
            (event.target instanceof Element &&
                event.target.closest(
                    '[role="dialog"]:not(.sidebar):not([inert])',
                ))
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

        const key =
            event.key.length === 1 ? event.key.toUpperCase() : event.key;
        if (
            sequence.current &&
            Date.now() - sequence.current.startedAt < 1200
        ) {
            sequence.current = null;
            const destination = goToShortcuts.find(
                (item) => item.key === key.toLowerCase(),
            );
            if (!destination) {
                return;
            }
            event.preventDefault();
            if ("view" in destination) {
                route.navigateToView(destination.view);
            } else {
                if (destination.state !== "saved") {
                    setArticleFilter(destination.state);
                }
                route.selectScope(ALL_FEEDS, destination.state);
            }
            return;
        }

        if (key === readerShortcuts.help) {
            event.preventDefault();
            setShortcutHelpOpen(true);
            return;
        }
        if (key === "G") {
            sequence.current = { startedAt: Date.now() };
            return;
        }
        const readerReady =
            route.view === "reader" &&
            !queue.loading &&
            (!route.pending || route.current().kind === "article");
        const appearance =
            route.route.kind === "settings" &&
            route.route.category === "appearance";
        if (
            (readerReady || appearance) &&
            (key === readerShortcuts.smaller || key === readerShortcuts.larger)
        ) {
            event.preventDefault();
            const step = key === readerShortcuts.smaller ? -1 : 1;
            const size = setArticleFontSize((current) => current + step);
            toast(`Article text size set to ${size}px`);
            return;
        }
        if (!readerReady) {
            return;
        }
        if (
            key === readerShortcuts.refresh &&
            !bootstrap.capabilities.manualRefresh
        ) {
            return;
        }
        if (event.shiftKey && key === readerShortcuts.refresh) {
            event.preventDefault();
            void refresh(ALL_FEEDS);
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
            if (
                scrollArticlePage(
                    readingWorkspaceRef.current,
                    event.shiftKey ? -1 : 1,
                )
            ) {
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
        const actions: Record<string, () => void> = {
            [readerShortcuts.next]: () => {
                if (!event.shiftKey || !event.repeat) {
                    void articleActions.moveArticle(
                        event.shiftKey ? "skip" : 1,
                        true,
                    );
                }
            },
            [readerShortcuts.previous]: () =>
                void articleActions.moveArticle(-1, true),
            ArrowRight: () => void articleActions.moveArticle(1, true),
            ArrowLeft: () => void articleActions.moveArticle(-1, true),
            [readerShortcuts.read]: () =>
                activeArticle && articleActions.toggleRead(activeArticle, true),
            [readerShortcuts.save]: () =>
                activeArticle && articleActions.toggleSave(activeArticle, true),
            [readerShortcuts.copy]: () =>
                void articleActions.copyArticleUrl(activeArticle),
            [readerShortcuts.source]: () =>
                articleActions.openArticleSource(activeArticle),
            [readerShortcuts.fullText]: () => {
                if (activeArticle) {
                    void articleEnrichment.toggleFullContent(activeArticle);
                }
            },
            [readerShortcuts.summary]: () => {
                if (activeArticle) {
                    articleEnrichment.toggleArticleSummary(activeArticle);
                }
            },
            [readerShortcuts.translate]: () => {
                if (activeArticle) {
                    articleEnrichment.toggleArticleTranslation(activeArticle);
                }
            },
            [readerShortcuts.refresh]: () => void refresh(route.readerRoute),
        };
        if (actions[key]) {
            event.preventDefault();
            actions[key]();
        }
    });
    useEffect(() => {
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, []);
}
