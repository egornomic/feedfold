import { type RefObject, useLayoutEffect, useRef } from "react";
import type { Article } from "../../../../shared/types";
import { BEFORE_UPDATE } from "../../../platform/updates";
import { useReaderPreferences } from "../../../session/provider";
import {
    articleContentView,
    fullContentToggleAction,
} from "../article/article-content";

export function scrollArticlePage(
    workspace: HTMLElement | null,
    direction: 1 | -1,
) {
    const pane = workspace?.querySelector<HTMLElement>(
        ".article-swipe-layer.is-active",
    );
    if (!pane) {
        return false;
    }
    pane.scrollTop += direction * pane.clientHeight * 0.85;
    return true;
}

// Anchor to the text instead of the page height. Images above the reader
// and line wrapping can change between visits.
function blocks(root: HTMLElement) {
    return root.querySelectorAll<HTMLElement>(
        ".article-content-layer[data-state=active] .article-content :is(p,h1,h2,h3,h4,h5,h6,pre,li,figure,table)",
    );
}

// Use layout coordinates. The reader animates the text into place on open.
function blockTop(block: HTMLElement, pane: HTMLElement) {
    let top = 0;
    let node: Element | null = block;
    while (node instanceof HTMLElement && node !== pane) {
        top += node.offsetTop;
        node = node.offsetParent;
    }
    return top;
}

export function useReadingProgress(
    documentRef: RefObject<HTMLElement | null>,
    enabled: boolean,
    article: Article,
    fullContentVisible: boolean,
    toggleFullContent: (article: Article) => void,
) {
    const { id } = article;
    const full = articleContentView(article, fullContentVisible) === "full";
    const progress = useReaderPreferences((state) => state.progress);
    // Restore the text once on open. The reader can then switch versions.
    const opened = useRef<number | null>(null);
    useLayoutEffect(() => {
        if (!enabled) {
            opened.current = null;
        } else if (opened.current !== id) {
            opened.current = id;
            if (
                fullContentToggleAction(article, fullContentVisible) ===
                    "show" &&
                progress.get(id)?.full
            ) {
                toggleFullContent(article);
            }
        }
    }, [enabled, id, article, progress, fullContentVisible, toggleFullContent]);

    useLayoutEffect(() => {
        const root = documentRef.current;
        const pane = root?.closest<HTMLElement>(".article-swipe-layer");
        if (!enabled || !root || !pane) {
            return;
        }

        const saved = progress.get(id);
        let last = pane.scrollTop;
        let resize: ResizeObserver | undefined;
        if (saved && saved.full === full) {
            if (saved.atEnd !== undefined) {
                progress.resumeAfterUpdate(null);
            }
            const restore = () => {
                const block = blocks(root)[saved.block];
                if (saved.atEnd) {
                    pane.scrollTop = pane.scrollHeight;
                } else if (block) {
                    pane.scrollTop = blockTop(block, pane) + saved.offset;
                } else if (saved.block === -1) {
                    pane.scrollTop = saved.offset;
                }
                last = pane.scrollTop;
            };
            restore();
            // The font and images can settle after the first layout.
            resize = new ResizeObserver(restore);
            resize.observe(root);
        }

        const atEnd = () =>
            pane.scrollTop > 0 &&
            pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1;
        const position = () => {
            const viewport = pane.getBoundingClientRect();
            const elements = blocks(root);
            let block = -1;
            let offset = pane.scrollTop;
            // Document order puts a list item or table before its paragraphs.
            // Descend into its first visible child, keeping the parent as fallback.
            for (const [index, element] of elements.entries()) {
                const parent = elements[block];
                if (parent && !parent.contains(element)) {
                    break;
                }
                const rect = element.getBoundingClientRect();
                if (rect.bottom > viewport.top && rect.top < viewport.bottom) {
                    block = index;
                    offset = viewport.top - rect.top;
                }
            }
            return { full, block, offset };
        };
        // Keep this tab's place for one update, even on the last paragraph.
        const beforeUpdate = () => {
            progress.resumeAfterUpdate({ id, ...position(), atEnd: atEnd() });
        };
        let timer: number | undefined;
        const save = () => {
            window.clearTimeout(timer);
            const top = pane.scrollTop;
            if (top === last || !pane.clientHeight) {
                return;
            }
            last = top;
            progress.save(id, top <= 0 || atEnd() ? null : position());
        };
        const schedule = () => {
            if (pane.scrollTop === last) {
                return;
            }
            resize?.disconnect();
            window.clearTimeout(timer);
            timer = window.setTimeout(save, 200);
        };
        pane.addEventListener("scroll", schedule);
        window.addEventListener(BEFORE_UPDATE, beforeUpdate);
        window.addEventListener("pagehide", save);
        document.addEventListener("visibilitychange", save);
        return () => {
            resize?.disconnect();
            save();
            pane.removeEventListener("scroll", schedule);
            window.removeEventListener(BEFORE_UPDATE, beforeUpdate);
            window.removeEventListener("pagehide", save);
            document.removeEventListener("visibilitychange", save);
        };
    }, [documentRef, enabled, id, full, progress]);
}
