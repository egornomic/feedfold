import { Popover } from "@base-ui/react/popover";
import { ArrowRightToLine, Layers, ListFilter } from "lucide-react";
import {
    AnimatePresence,
    LayoutGroup,
    motion,
    useReducedMotion,
} from "motion/react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { AiCustomPrompt, Article } from "../../../../shared/types";
import { useInterfaceState } from "../../../app/session-state";
import {
    type AnimationOrigin,
    surfaceTransition,
    triggerCenter,
} from "../../../ui/motion";
import { PassageFold } from "../../../ui/passage-fold";
import type { FeedActionHandler } from "../../feeds/feed-management";
import { useReadingProgress } from "../interaction/reading-progress";
import {
    captureTextSelection,
    restoreTextSelection,
    type TextSelectionSnapshot,
} from "../interaction/text-selection";
import { ArticleContentSkeleton } from "../reader-states";
import {
    ArticleSummaryPanel,
    ArticleTranslationNotice,
} from "./article-ai-panels";
import type {
    ArticleSummaryViewState,
    ArticleTranslationViewState,
} from "./article-ai-state";
import { ArticleBody } from "./article-body";
import { articleContentView } from "./article-content";
import type { StoryGroup } from "./article-format";
import { ArticleHeader } from "./article-header";
import { ArticleMediaPlayer } from "./article-media";
import { useFilteredContent } from "./content-rules";

interface SelectionMenuState {
    text: string;
    sourceLine: string;
    selection: TextSelectionSnapshot;
    bounds: DOMRect;
}

export interface ArticleView {
    article: Article;
    story: StoryGroup | undefined;
    contentLoaded: boolean;
    contentError: string | null;
    fullContentVisible: boolean;
    summaryState: ArticleSummaryViewState;
    translationState: ArticleTranslationViewState;
}

export function ArticleDocument({
    article,
    view,
    active,
    contentPlaceholder,
    translationLanguage,
    customPrompts,
    showYouTubeDescriptions,
    onFeedAction,
    onToggleFullContent,
    onRegenerateSummary,
    onOpenAiSettings,
    onSkipGroup,
    onFilterSelection,
}: {
    article: Article;
    view: ArticleView | undefined;
    active: boolean;
    contentPlaceholder?: React.ReactNode;
    translationLanguage: string;
    customPrompts: AiCustomPrompt[];
    showYouTubeDescriptions: boolean;
    onFeedAction: FeedActionHandler<number>;
    onToggleFullContent: (article: Article) => void;
    onRegenerateSummary: (article: Article) => void;
    onOpenAiSettings: () => void;
    onSkipGroup: () => void;
    onFilterSelection: (
        article: Article,
        text: string,
        origin: AnimationOrigin,
    ) => void;
}) {
    const story = view?.story;
    const fullContentVisible = view?.fullContentVisible ?? false;
    const documentRef = useRef<HTMLDivElement>(null);
    const setManagementRequest = useInterfaceState(
        (state) => state.setManagementRequest,
    );
    const full = articleContentView(article, fullContentVisible) === "full";
    const { loading, filtered } = useFilteredContent(article, full);
    const placeholder =
        contentPlaceholder ?? (loading ? <ArticleContentSkeleton /> : null);
    useReadingProgress(
        documentRef,
        active && !!view?.contentLoaded,
        article,
        fullContentVisible,
        onToggleFullContent,
    );
    useLayoutEffect(() => {
        if (!active) {
            for (const media of documentRef.current?.querySelectorAll<HTMLMediaElement>(
                "video, audio",
            ) ?? []) {
                media.pause();
            }
        }
    }, [active]);
    const reduced = Boolean(useReducedMotion());
    const menuRef = useRef<HTMLDivElement>(null);
    const [selectionMenu, setSelectionMenu] =
        useState<SelectionMenuState | null>(null);
    const retainedSelectionMenu = useRef<SelectionMenuState | null>(
        selectionMenu,
    );
    if (selectionMenu) {
        retainedSelectionMenu.current = selectionMenu;
    }
    const displayedSelectionMenu =
        selectionMenu ?? retainedSelectionMenu.current;

    const showSelectionMenu = useCallback(() => {
        const root = documentRef.current;
        const selection = window.getSelection();
        if (
            !root ||
            !selection ||
            selection.isCollapsed ||
            selection.rangeCount === 0 ||
            !root.contains(selection.anchorNode) ||
            !root.contains(selection.focusNode)
        ) {
            setSelectionMenu(null);
            return;
        }

        const selectionSnapshot = captureTextSelection(root, selection);
        const text = selection.toString().replace(/\s+/g, " ").trim();
        const range = selection.getRangeAt(0);
        const bounds = range.getBoundingClientRect();
        if (
            !selectionSnapshot ||
            !text ||
            (bounds.width === 0 && bounds.height === 0)
        ) {
            setSelectionMenu(null);
            return;
        }

        const start = range.startContainer;
        const paragraph = (
            start instanceof Element ? start : start.parentElement
        )?.closest<HTMLElement>(
            ".article-content-layer.is-original .article-content :is(p, div:not(:has(> *)))",
        );
        const line = paragraph?.innerText.replace(/\s+/gu, " ").trim();
        setSelectionMenu({
            text,
            sourceLine: line?.includes(text) ? line : "",
            selection: selectionSnapshot,
            bounds,
        });
    }, []);

    useEffect(() => {
        const root = documentRef.current;
        if (!root) {
            return;
        }

        const dismiss = () => setSelectionMenu(null);
        root.addEventListener("pointerdown", dismiss);
        root.addEventListener("pointerup", showSelectionMenu);
        root.addEventListener("keyup", showSelectionMenu);
        return () => {
            root.removeEventListener("pointerdown", dismiss);
            root.removeEventListener("pointerup", showSelectionMenu);
            root.removeEventListener("keyup", showSelectionMenu);
        };
    }, [showSelectionMenu]);

    useLayoutEffect(() => {
        const root = documentRef.current;
        if (!root || !selectionMenu) {
            return;
        }
        restoreTextSelection(root, selectionMenu.selection);
    }, [selectionMenu]);

    useEffect(() => {
        if (!selectionMenu) {
            return;
        }
        const dismiss = () => setSelectionMenu(null);
        window.addEventListener("resize", dismiss);
        window.addEventListener("scroll", dismiss, true);
        return () => {
            window.removeEventListener("resize", dismiss);
            window.removeEventListener("scroll", dismiss, true);
        };
    }, [selectionMenu]);

    return (
        <>
            <div ref={documentRef} className="article-document">
                {story && (
                    <div className="story-bar">
                        <span>
                            <Layers aria-hidden="true" size={16} />
                            {story.articles.findIndex(
                                (row) => row.id === article.id,
                            ) + 1}{" "}
                            of {story.label}
                        </span>
                        {story.articles.at(-1)?.id !== article.id && (
                            <button type="button" onClick={onSkipGroup}>
                                Skip group
                                <ArrowRightToLine
                                    aria-hidden="true"
                                    size={16}
                                />
                            </button>
                        )}
                    </div>
                )}
                {view && (
                    <ArticleHeader
                        article={article}
                        id={`article-${article.id}-title`}
                        onFeedAction={onFeedAction}
                    />
                )}
                <div className="article-document-flow">
                    <LayoutGroup>
                        <AnimatePresence initial={false} custom={{ reduced }}>
                            {view && view.summaryState.kind !== "closed" ? (
                                <ArticleSummaryPanel
                                    article={article}
                                    state={view.summaryState}
                                    customPrompts={customPrompts}
                                    onRegenerate={onRegenerateSummary}
                                    onOpenSettings={onOpenAiSettings}
                                />
                            ) : null}
                        </AnimatePresence>
                        <motion.div
                            layout="position"
                            transition={{
                                layout: reduced
                                    ? { duration: 0 }
                                    : surfaceTransition(false),
                            }}
                            className="article-reading-flow"
                        >
                            {view && (
                                <ArticleTranslationNotice
                                    state={view.translationState}
                                    language={translationLanguage}
                                    onOpenSettings={onOpenAiSettings}
                                />
                            )}
                            {article.media ? (
                                <ArticleMediaPlayer
                                    article={article}
                                    active={active}
                                />
                            ) : null}
                            {view &&
                                (placeholder ?? (
                                    <ArticleBody
                                        article={article}
                                        filteredHtml={filtered}
                                        fullContentVisible={fullContentVisible}
                                        translationState={view.translationState}
                                        showYouTubeDescriptions={
                                            showYouTubeDescriptions
                                        }
                                        onToggleFullContent={
                                            onToggleFullContent
                                        }
                                    />
                                ))}
                        </motion.div>
                    </LayoutGroup>
                </div>
            </div>
            {displayedSelectionMenu ? (
                <Popover.Root
                    open={selectionMenu !== null}
                    onOpenChange={(open, details) => {
                        if (!open) {
                            if (details.reason === "escape-key") {
                                window.getSelection()?.removeAllRanges();
                            }
                            setSelectionMenu(null);
                        }
                    }}
                >
                    <Popover.Portal>
                        <Popover.Positioner
                            className="overlay-positioner"
                            anchor={{
                                getBoundingClientRect: () =>
                                    displayedSelectionMenu.bounds,
                            }}
                            side="top"
                            align="center"
                            sideOffset={8}
                            collisionPadding={8}
                        >
                            <Popover.Popup
                                ref={menuRef}
                                className="overlay-menu article-selection-menu"
                                role="toolbar"
                                aria-orientation="vertical"
                                aria-label="Selected text actions"
                                initialFocus={false}
                                finalFocus={false}
                            >
                                <button
                                    type="button"
                                    onPointerDown={(event) =>
                                        event.preventDefault()
                                    }
                                    onClick={(event) => {
                                        const { text } = displayedSelectionMenu;
                                        setSelectionMenu(null);
                                        onFilterSelection(
                                            article,
                                            text,
                                            triggerCenter(event.currentTarget),
                                        );
                                    }}
                                >
                                    <ListFilter aria-hidden="true" size={17} />
                                    Filter articles
                                </button>
                                {displayedSelectionMenu.sourceLine && (
                                    <button
                                        type="button"
                                        onPointerDown={(event) =>
                                            event.preventDefault()
                                        }
                                        onClick={(event) => {
                                            setSelectionMenu(null);
                                            setManagementRequest({
                                                kind: "create-content-rule",
                                                article,
                                                full,
                                                sourceLine:
                                                    displayedSelectionMenu.sourceLine,
                                                pattern:
                                                    displayedSelectionMenu.text,
                                                origin: triggerCenter(
                                                    event.currentTarget,
                                                ),
                                            });
                                        }}
                                    >
                                        <PassageFold size={17} />
                                        Hide from article
                                    </button>
                                )}
                            </Popover.Popup>
                        </Popover.Positioner>
                    </Popover.Portal>
                </Popover.Root>
            ) : null}
        </>
    );
}
