import { useCallback, useEffect, useEffectEvent, useState } from "react";
import type { Article } from "../../../../shared/types.js";

// Only articles actually seen during this visit can be passed by a deliberate scroll.
export class PassedArticles {
    private seen = new Map<number, number>();

    observe(
        id: number,
        top: number,
        bottom: number,
        viewportTop: number,
        viewportBottom: number,
    ) {
        if (
            (bottom > viewportTop && top < viewportBottom) ||
            this.seen.has(id)
        ) {
            this.seen.set(id, bottom);
        }
    }

    passed(scrollTop: number): number[] {
        const ids: number[] = [];
        for (const [id, bottom] of this.seen) {
            if (bottom <= scrollTop) {
                ids.push(id);
                this.seen.delete(id);
            }
        }
        return ids;
    }
}

export function useMarkReadOnScroll(
    articles: Article[],
    enabled: boolean,
    onMarkPassedRead: (articles: Article[]) => Promise<unknown>,
) {
    const [scroller, setScroller] = useState<HTMLElement | null>(null);
    const markPassed = useEffectEvent(
        (queued: Set<number>, pending: Set<number>) => {
            const batch = articles.filter(
                (article) =>
                    queued.has(article.id) &&
                    !article.isRead &&
                    !pending.has(article.id),
            );
            queued.clear();
            if (!batch.length) {
                return;
            }
            for (const article of batch) {
                pending.add(article.id);
            }
            void onMarkPassedRead(batch).finally(() => {
                for (const article of batch) {
                    pending.delete(article.id);
                }
            });
        },
    );

    useEffect(() => {
        if (!scroller || !enabled) {
            return;
        }
        let intentUntil = 0;
        const passed = new PassedArticles();
        const queued = new Set<number>();
        const pending = new Set<number>();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lastTop = scroller.scrollTop;
        const measure = () => {
            const top = scroller.getBoundingClientRect().top;
            const scrollTop = scroller.scrollTop;
            const bottom = scrollTop + scroller.clientHeight;
            for (const row of scroller.querySelectorAll<HTMLElement>(
                ".virtual-article-row",
            )) {
                const rect = row.getBoundingClientRect();
                passed.observe(
                    Number(row.dataset.articleId),
                    rect.top - top + scrollTop,
                    rect.bottom - top + scrollTop,
                    scrollTop,
                    bottom,
                );
            }
        };
        const flush = () => {
            timer = undefined;
            markPassed(queued, pending);
        };
        const scroll = () => {
            const down = scroller.scrollTop > lastTop;
            lastTop = scroller.scrollTop;
            measure();
            if (!down) {
                return;
            }
            const passedIds = passed.passed(scroller.scrollTop);
            if (performance.now() >= intentUntil) {
                return;
            }
            for (const id of passedIds) {
                queued.add(id);
            }
            if (!timer && queued.size) {
                timer = setTimeout(flush, 250);
            }
        };
        const intent = () => {
            const now = performance.now();
            // The first wheel event can move every visible row out of the list.
            if (now >= intentUntil) {
                measure();
            }
            intentUntil = now + 1500;
        };
        const pointer = (event: PointerEvent) => {
            if (event.target === scroller) {
                intent();
            }
        };
        const keyboard = (event: KeyboardEvent) => {
            if (
                event.target instanceof Element &&
                event.target.closest("input, textarea, [contenteditable=true]")
            ) {
                return;
            }
            if (["ArrowDown", "PageDown", "End", " "].includes(event.key)) {
                intent();
            }
        };
        scroller.addEventListener("scroll", scroll, { passive: true });
        // A blocking listener records intent before a large compositor scroll can
        // recycle the wheel target. It never prevents the browser's default scroll.
        scroller.addEventListener("wheel", intent, {
            passive: false,
            capture: true,
        });
        scroller.addEventListener("touchmove", intent, { passive: true });
        scroller.addEventListener("pointerdown", pointer, { passive: true });
        window.addEventListener("keydown", keyboard, true);
        return () => {
            clearTimeout(timer);
            scroller.removeEventListener("scroll", scroll);
            scroller.removeEventListener("wheel", intent, true);
            scroller.removeEventListener("touchmove", intent);
            scroller.removeEventListener("pointerdown", pointer);
            window.removeEventListener("keydown", keyboard, true);
        };
    }, [scroller, enabled]);

    return useCallback(
        (element: HTMLElement | Window | null) =>
            setScroller(element instanceof HTMLElement ? element : null),
        [],
    );
}
