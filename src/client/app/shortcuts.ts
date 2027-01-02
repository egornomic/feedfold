import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { toast } from "sonner";
import { ALL_FEEDS } from "../../shared/app-routes";
import type { Article, BootstrapData } from "../../shared/types";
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
import { isSearchShortcut } from "../ui/search-shortcuts";

interface AppShortcuts {
    bootstrap: BootstrapData | null;
    drawerOpen: boolean;
    route: ReaderNavigation;
    queue: ArticleQueueController;
    articleActions: ArticleActions;
    articleEnrichment: ArticleEnrichmentController;
    readingWorkspaceRef: RefObject<HTMLDivElement | null>;
}

function acceptsSingleKey({ target, ctrlKey, metaKey, altKey }: KeyboardEvent) {
    if (ctrlKey || metaKey || altKey) {
        return false;
    }
    return !(
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input,textarea,select"))
    );
}

function pageWithSpace(event: KeyboardEvent, workspace: HTMLDivElement | null) {
    const { target } = event;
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
    if (scrollArticlePage(workspace, event.shiftKey ? -1 : 1)) {
        event.preventDefault();
    }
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
    const dialogOpen = useInterfaceState((state) =>
        Boolean(
            state.managementRequest || state.jumpOpen || state.shortcutHelpOpen,
        ),
    );
    const setJumpOpen = useInterfaceState((state) => state.setJumpOpen);
    const setShortcutHelpOpen = useInterfaceState(
        (state) => state.setShortcutHelpOpen,
    );
    const setArticleFontSize = useReaderPreferences(
        (state) => state.setArticleFontSize,
    );
    const setArticleFilter = useReaderPreferences(
        (state) => state.setArticleFilter,
    );
    const goToUntil = useRef(0);

    function goTo(event: KeyboardEvent) {
        goToUntil.current = 0;
        const destination = goToShortcuts.find(
            (item) => item.key === event.key.toLowerCase(),
        );
        if (!destination) {
            return;
        }
        event.preventDefault();
        if ("view" in destination) {
            route.navigateToView(destination.view);
            return;
        }
        if (destination.state !== "saved") {
            setArticleFilter(destination.state);
        }
        route.selectScope(ALL_FEEDS, destination.state);
    }

    function readerKey(key: string, event: KeyboardEvent) {
        if (key === " ") {
            return pageWithSpace(event, readingWorkspaceRef.current);
        }
        const view = readingViews.find((item) => item.shortcut === key);
        if (view) {
            event.preventDefault();
            route.changeReadingMode(view.mode);
            return;
        }
        const { activeArticle } = queue;
        function onArticle(command: (article: Article) => void) {
            return () => {
                if (activeArticle) {
                    command(activeArticle);
                }
            };
        }
        const previous = () => void articleActions.moveArticle(-1, true);
        const actions: Record<string, (() => void) | undefined> = {
            [readerShortcuts.next]: () => {
                if (!event.shiftKey || !event.repeat) {
                    void articleActions.moveArticle(
                        event.shiftKey ? "skip" : 1,
                        true,
                    );
                }
            },
            [readerShortcuts.previous]: previous,
            ArrowLeft: previous,
            ArrowRight: () => void articleActions.moveArticle(1, true),
            [readerShortcuts.copy]: () =>
                void articleActions.copyArticleUrl(activeArticle),
            [readerShortcuts.source]: () =>
                articleActions.openArticleSource(activeArticle),
            [readerShortcuts.refresh]: bootstrap?.capabilities.manualRefresh
                ? () =>
                      void refresh(
                          event.shiftKey ? ALL_FEEDS : route.readerRoute,
                      )
                : undefined,
            [readerShortcuts.read]: onArticle((article) =>
                articleActions.toggleRead(article, true),
            ),
            [readerShortcuts.save]: onArticle((article) =>
                articleActions.toggleSave(article, true),
            ),
            [readerShortcuts.fullText]: onArticle(
                (article) => void articleEnrichment.toggleFullContent(article),
            ),
            [readerShortcuts.summary]: onArticle(
                articleEnrichment.toggleArticleSummary,
            ),
            [readerShortcuts.translate]: onArticle(
                articleEnrichment.toggleArticleTranslation,
            ),
        };
        const action = actions[key];
        if (action) {
            event.preventDefault();
            action();
        }
    }

    function singleKey(event: KeyboardEvent) {
        if (Date.now() < goToUntil.current) {
            return goTo(event);
        }
        const key =
            event.key.length === 1 ? event.key.toUpperCase() : event.key;
        switch (key) {
            case "G":
                goToUntil.current = Date.now() + 1200;
                return;
            case readerShortcuts.help:
                event.preventDefault();
                return setShortcutHelpOpen(true);
            case readerShortcuts.smaller:
                return resizeText(event, -1);
            case readerShortcuts.larger:
                return resizeText(event, 1);
        }
        if (readerReady()) {
            readerKey(key, event);
        }
    }

    function resizeText(event: KeyboardEvent, step: number) {
        const appearance =
            route.route.kind === "settings" &&
            route.route.category === "appearance";
        if (!appearance && !readerReady()) {
            return;
        }
        event.preventDefault();
        const size = setArticleFontSize((current) => current + step);
        toast(`Article text size set to ${size}px`);
    }

    function readerReady() {
        return (
            route.view === "reader" &&
            !queue.loading &&
            (!route.pending || route.current().kind === "article")
        );
    }

    const canReturnToQueue = !drawerOpen && route.routedArticleId !== null;
    const singleKeysEnabled =
        !drawerOpen && bootstrap?.settings.singleKeyShortcuts;
    const handleKey = useEffectEvent((event: KeyboardEvent) => {
        if (
            event.defaultPrevented ||
            dialogOpen ||
            (event.target instanceof Element &&
                event.target.closest(
                    '[role="dialog"]:not(.sidebar):not([inert])',
                ))
        ) {
            return;
        }
        if (bootstrap && isSearchShortcut(event, "jump")) {
            event.preventDefault();
            goToUntil.current = 0;
            setJumpOpen(true);
            return;
        }
        if (event.key === "Escape") {
            if (canReturnToQueue && !event.repeat) {
                articleActions.returnToQueue(true);
            }
            return;
        }
        if (singleKeysEnabled && acceptsSingleKey(event)) {
            singleKey(event);
        }
    });
    useEffect(() => {
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, []);
}
