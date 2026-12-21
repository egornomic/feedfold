import {
    Children,
    cloneElement,
    type ReactElement,
    type ReactNode,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    type ContextProp,
    type ItemProps,
    type ListProps,
    Virtuoso,
    type VirtuosoHandle,
} from "react-virtuoso";
import type { Article } from "../../../../shared/types";
import { PassedArticles } from "../interaction/reading-position";

type RowProps = ItemProps<Article> & {
    context: ListContext;
    retained?: boolean;
};
type Row = ReactElement<RowProps>;
interface ListContext {
    retained: ReadonlySet<number>;
    offsets: Map<number, number>;
    articles: Article[];
    renderArticle: (article: Article, index: number) => ReactNode;
    hasMore: boolean;
    loadingMore: boolean;
    loadMoreError: boolean;
    loadMore: () => void;
}

function ArticleRow({
    item,
    context,
    children: _children,
    retained,
    ...props
}: RowProps) {
    const { renderArticle } = context;
    const index = props["data-item-index"];
    const content = useMemo(
        () => renderArticle(item, index),
        [renderArticle, item, index],
    );
    return (
        <li
            {...props}
            data-index={retained ? undefined : props["data-index"]}
            data-article-id={item.id}
            className="virtual-article-row"
            aria-posinset={index + 1}
            aria-setsize={context.articles.length}
        >
            {content}
        </li>
    );
}

// Keep the SAME keyed nodes under the SAME parent. Moving an iframe into a portal
// or parking container reloads it, and removing a selected text node clears its range.
function ArticleRows({
    context,
    children,
    style,
    ...props
}: ListProps & ContextProp<ListContext>) {
    const previous = useRef(new Map<number, Row>());
    const rows = new Map<number, Row>();
    for (const child of Children.toArray(children) as Row[]) {
        rows.set(child.props.item.id, child);
    }
    for (const id of context.retained) {
        if (rows.has(id)) {
            continue;
        }
        const row = previous.current.get(id);
        const article = context.articles.find((item) => item.id === id);
        if (!row || !article) {
            continue;
        }
        rows.set(
            id,
            cloneElement(row, {
                item: article,
                context,
                // Retained rows are outside Virtuoso's measurement window and normal flow.
                retained: true,
                style: {
                    position: "absolute",
                    top: context.offsets.get(id) ?? 0,
                    left: 0,
                    right: 0,
                },
            }),
        );
    }
    previous.current = rows;
    const last = context.articles.at(-1);
    const lastRow = last && rows.get(last.id);
    return (
        <>
            {/* biome-ignore lint/a11y/useSemanticElements: Virtuoso needs a div ref. */}
            <div
                {...props}
                role="list"
                style={{ ...style, position: "relative" }}
            >
                {[...rows.values()].sort(
                    (a, b) =>
                        a.props["data-item-index"] - b.props["data-item-index"],
                )}
            </div>
            {lastRow && !lastRow.props.retained ? (
                <ArticleFooter context={context} />
            ) : null}
        </>
    );
}

function ArticleFooter({ context }: ContextProp<ListContext>) {
    return (
        <div
            className={`virtual-article-footer${context.hasMore ? "" : " is-end"}`}
            aria-live="polite"
        >
            {context.hasMore ? (
                <button
                    type="button"
                    className="secondary-button"
                    disabled={context.loadingMore}
                    onClick={context.loadMore}
                >
                    {context.loadingMore
                        ? "Loading more articles…"
                        : context.loadMoreError
                          ? "Try loading more articles again"
                          : "Load more articles"}
                </button>
            ) : (
                <span>No more articles here</span>
            )}
        </div>
    );
}
function ArticleHeader() {
    return <div className="virtual-article-header" />;
}
const components = {
    Item: ArticleRow,
    List: ArticleRows,
    Header: ArticleHeader,
};
const articleKey = (_index: number, article: Article) => article.id;

export function VirtualArticles({
    articles,
    activeId,
    initialIndex,
    topAlignedId,
    expanded = false,
    enabled,
    markReadOnScroll,
    onMarkPassedRead,
    hasMore,
    loadingMore,
    loadMoreError,
    onLoadMore,
    children,
}: {
    articles: Article[];
    activeId: number | null;
    initialIndex?: number | undefined;
    topAlignedId?: number | null;
    expanded?: boolean;
    enabled: boolean;
    markReadOnScroll: boolean;
    onMarkPassedRead: (articles: Article[]) => Promise<unknown>;
    hasMore: boolean;
    loadingMore: boolean;
    loadMoreError: boolean;
    onLoadMore: () => void;
    children: (article: Article, index: number) => ReactNode;
}) {
    const virtuoso = useRef<VirtuosoHandle>(null);
    const [scroller, setScroller] = useState<HTMLElement | null>(null);
    const [retained, setRetained] = useState<ReadonlySet<number>>(new Set());
    const offsets = useRef(new Map<number, number>());
    const latest = useRef({
        articles,
        enabled,
        markReadOnScroll,
        onMarkPassedRead,
    });
    latest.current = { articles, enabled, markReadOnScroll, onMarkPassedRead };
    const intentUntil = useRef(0);
    const previousActive = useRef(activeId);

    useLayoutEffect(() => {
        if (!enabled) {
            return;
        }
        const changed = previousActive.current !== activeId;
        previousActive.current = activeId;
        // Focusing an image inside a tall post must not scroll it away
        // between pointer down and click. Only keyboard navigation aligns it.
        if (!changed || (expanded && topAlignedId !== activeId)) {
            return;
        }
        const index = latest.current.articles.findIndex(
            (article) => article.id === activeId,
        );
        if (index < 0) {
            return;
        }
        intentUntil.current = 0;
        if (topAlignedId !== activeId) {
            virtuoso.current?.scrollIntoView({ index, align: "start" });
            return;
        }
        // Let the list mount new rows before looking up the keyboard target.
        const frame = requestAnimationFrame(() => {
            const row = scroller?.querySelector(
                `[data-index][data-article-id="${activeId}"]`,
            );
            if (row) {
                row.scrollIntoView({ block: "start" });
            } else {
                // Use the virtual row's position once. An index scroll retries
                // on resize and can override a newer manual scroll.
                virtuoso.current?.scrollIntoView({
                    index,
                    calculateViewLocation: ({ itemTop }) => {
                        scroller?.scrollTo({ top: itemTop });
                        return null;
                    },
                });
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [activeId, enabled, expanded, scroller, topAlignedId]);

    useEffect(() => {
        if (!scroller || (!expanded && !markReadOnScroll)) {
            return;
        }
        const passed = new PassedArticles();
        const queued = new Set<number>();
        const pending = new Set<number>();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lastTop = scroller.scrollTop;
        let anchor: {
            element: HTMLElement;
            offset: number;
            articleId: number;
            rowTop: number;
        } | null = null;
        let resizeFrame: number | null = null;
        const list = expanded
            ? scroller.querySelector<HTMLElement>('[role="list"]')
            : null;
        const docking = new WeakMap<
            HTMLElement,
            { lead: number; radius: number }
        >();
        const rows = () => [
            ...scroller.querySelectorAll<HTMLElement>(".virtual-article-row"),
        ];
        const measure = () => {
            if (!latest.current.enabled || !scroller.clientHeight) {
                return;
            }
            const top = scroller.getBoundingClientRect().top;
            const bottom = top + scroller.clientHeight;
            const scrollTop = scroller.scrollTop;
            const radii: [HTMLElement, string][] = [];
            let first: HTMLElement | undefined;
            for (const row of rows()) {
                // A grouped row can start with a feed heading before the story.
                const card = row.lastElementChild ?? row;
                const rect = card.getBoundingClientRect();
                const actions = expanded
                    ? row.querySelector<HTMLElement>(".expanded-actions")
                    : null;
                if (actions) {
                    let corners = docking.get(actions);
                    if (!corners) {
                        corners = {
                            lead: Number.parseFloat(
                                getComputedStyle(card).borderBottomRightRadius,
                            ),
                            radius: Number.parseFloat(
                                getComputedStyle(actions).borderTopRightRadius,
                            ),
                        };
                        docking.set(actions, corners);
                    }
                    const progress = Math.min(
                        1,
                        Math.max(
                            0,
                            (top +
                                actions.offsetHeight +
                                corners.lead -
                                rect.bottom) /
                                corners.lead,
                        ),
                    );
                    const radius = `${Math.round(corners.radius * progress * 100) / 100}px`;
                    if (actions.style.borderBottomRightRadius !== radius) {
                        radii.push([actions, radius]);
                    }
                }
                passed.observe(
                    Number(row.dataset.articleId),
                    rect.top - top + scrollTop,
                    rect.bottom - top + scrollTop,
                    scrollTop,
                    scrollTop + bottom - top,
                );
                if (!first && rect.bottom > top + 1 && rect.top < bottom) {
                    first = row;
                }
            }
            if (!first) {
                return;
            }
            const articleId = Number(first.dataset.articleId);
            const block =
                [
                    ...first.querySelectorAll<HTMLElement>(
                        "h2, p, img, pre, video, iframe",
                    ),
                ].find(
                    (element) =>
                        element.getBoundingClientRect().bottom > top + 1,
                ) ?? first;
            anchor = {
                element: block,
                offset: block.getBoundingClientRect().top + scrollTop,
                articleId,
                rowTop: first.getBoundingClientRect().top - top,
            };
            // Apply style changes only after the last geometry read.
            for (const [actions, radius] of radii) {
                actions.style.borderBottomRightRadius = radius;
                actions.style.borderBottomLeftRadius = radius;
            }
        };
        const flush = () => {
            timer = undefined;
            const state = latest.current;
            const batch = state.articles.filter(
                (article) =>
                    queued.has(article.id) &&
                    !article.isRead &&
                    !pending.has(article.id),
            );
            queued.clear();
            if (!state.enabled || !state.markReadOnScroll || !batch.length) {
                return;
            }
            for (const article of batch) {
                pending.add(article.id);
            }
            void state.onMarkPassedRead(batch).finally(() => {
                for (const article of batch) {
                    pending.delete(article.id);
                }
            });
        };
        const scroll = () => {
            const down = scroller.scrollTop > lastTop;
            lastTop = scroller.scrollTop;
            measure();
            if (!down) {
                return;
            }
            const passedIds = passed.passed(scroller.scrollTop);
            if (
                performance.now() >= intentUntil.current ||
                !latest.current.enabled ||
                !latest.current.markReadOnScroll
            ) {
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
            intentUntil.current = performance.now() + 1500;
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
        const heights = new WeakMap<Element, number>();
        const resize = new ResizeObserver((entries) => {
            let changed = false;
            for (const entry of entries) {
                const height =
                    entry.borderBoxSize[0]?.blockSize ??
                    entry.target.getBoundingClientRect().height;
                const previous = heights.get(entry.target);
                if (previous !== undefined && Math.abs(previous - height) > 1) {
                    changed = true;
                }
                heights.set(entry.target, height);
            }
            // Keep the first article fully visible when the toolbar changes height.
            if (!anchor || scroller.scrollTop === 0) {
                measure();
                return;
            }
            if (!changed || !latest.current.enabled || resizeFrame !== null) {
                return;
            }
            const saved = anchor;
            // Compare positions in the document so a scroll between frames
            // cannot be mistaken for an image moving the text.
            const displacement = () =>
                saved.element.getBoundingClientRect().top +
                scroller.scrollTop -
                saved.offset;
            // Hold the reading position during the frame Virtuoso needs to
            // measure the rows. Scrolling earlier can evict the visible article.
            if (list && saved.element.isConnected) {
                const delta = displacement();
                if (Math.abs(delta) <= 1) {
                    return;
                }
                list.style.translate = `0 ${-delta}px`;
            }
            resizeFrame = requestAnimationFrame(() => {
                resizeFrame = null;
                if (list) {
                    list.style.translate = "";
                }
                intentUntil.current = 0;
                if (saved.element.isConnected) {
                    scroller.scrollTop += displacement();
                } else {
                    const index = latest.current.articles.findIndex(
                        (article) => article.id === saved.articleId,
                    );
                    if (index >= 0) {
                        virtuoso.current?.scrollToIndex({
                            index,
                            align: "start",
                            offset: -saved.rowTop,
                        });
                    }
                }
                lastTop = scroller.scrollTop;
                measure();
            });
        });
        const observed = new Set<HTMLElement>();
        const observe = () => {
            const mounted = new Set(rows());
            for (const row of observed) {
                if (!mounted.has(row)) {
                    resize.unobserve(row);
                    observed.delete(row);
                }
            }
            for (const row of mounted) {
                if (!observed.has(row)) {
                    resize.observe(row);
                    observed.add(row);
                }
            }
        };
        const mutations = new MutationObserver(observe);
        mutations.observe(scroller, { childList: true, subtree: true });
        observe();
        scroller.addEventListener("scroll", scroll, { passive: true });
        // A blocking listener records intent before a large compositor scroll can
        // recycle the wheel target. It never prevents the browser's default scroll.
        scroller.addEventListener("wheel", intent, {
            passive: !markReadOnScroll,
            capture: true,
        });
        scroller.addEventListener("touchmove", intent, { passive: true });
        scroller.addEventListener("pointerdown", pointer, { passive: true });
        window.addEventListener("keydown", keyboard, true);
        return () => {
            clearTimeout(timer);
            if (resizeFrame !== null) {
                cancelAnimationFrame(resizeFrame);
                if (list) {
                    list.style.translate = "";
                }
            }
            resize.disconnect();
            mutations.disconnect();
            scroller.removeEventListener("scroll", scroll);
            scroller.removeEventListener("wheel", intent, true);
            scroller.removeEventListener("touchmove", intent);
            scroller.removeEventListener("pointerdown", pointer);
            window.removeEventListener("keydown", keyboard, true);
        };
    }, [scroller, expanded, markReadOnScroll]);

    useEffect(() => {
        if (!expanded || !scroller) {
            return;
        }
        const frames = new Set<number>();
        const update = () => {
            const protectedIds = new Set(frames);
            const selection = window.getSelection();
            for (const row of scroller.querySelectorAll<HTMLElement>(
                ".virtual-article-row",
            )) {
                const selected =
                    selection &&
                    !selection.isCollapsed &&
                    Array.from({ length: selection.rangeCount }, (_, index) =>
                        selection.getRangeAt(index),
                    ).some((range) => range.intersectsNode(row));
                const playing = [
                    ...row.querySelectorAll<HTMLMediaElement>("video, audio"),
                ].some((media) => !media.paused && !media.ended);
                if (
                    selected ||
                    playing ||
                    row.contains(document.activeElement)
                ) {
                    protectedIds.add(Number(row.dataset.articleId));
                }
            }
            setRetained((current) =>
                current.size === protectedIds.size &&
                [...current].every((id) => protectedIds.has(id))
                    ? current
                    : protectedIds,
            );
        };
        const frameInteraction = (event: Event) => {
            const target =
                event.target instanceof Element
                    ? event.target
                    : document.activeElement;
            const row = target?.closest<HTMLElement>(".virtual-article-row");
            if (
                row &&
                (target?.closest(".article-media-player") ||
                    target?.tagName === "IFRAME")
            ) {
                frames.add(Number(row.dataset.articleId));
            }
            update();
        };
        document.addEventListener("selectionchange", update);
        for (const name of ["play", "pause", "ended", "focusin", "focusout"]) {
            scroller.addEventListener(name, update, true);
        }
        scroller.addEventListener("pointerdown", frameInteraction, true);
        scroller.addEventListener("click", frameInteraction, true);
        window.addEventListener("blur", frameInteraction);
        return () => {
            document.removeEventListener("selectionchange", update);
            for (const name of [
                "play",
                "pause",
                "ended",
                "focusin",
                "focusout",
            ]) {
                scroller.removeEventListener(name, update, true);
            }
            scroller.removeEventListener("pointerdown", frameInteraction, true);
            scroller.removeEventListener("click", frameInteraction, true);
            window.removeEventListener("blur", frameInteraction);
        };
    }, [expanded, scroller]);

    const loadMore = useCallback(() => {
        if (enabled && hasMore && !loadingMore) {
            onLoadMore();
        }
    }, [enabled, hasMore, loadingMore, onLoadMore]);
    return (
        <Virtuoso
            ref={virtuoso}
            className={expanded ? "expanded-stream" : "article-list"}
            aria-label={expanded ? "Expanded articles" : "Articles"}
            data={articles}
            {...(expanded ? {} : { defaultItemHeight: 125 })}
            initialTopMostItemIndex={initialIndex}
            computeItemKey={articleKey}
            components={components}
            context={{
                retained,
                offsets: offsets.current,
                articles,
                renderArticle: children,
                hasMore,
                loadingMore,
                loadMoreError,
                loadMore,
            }}
            scrollerRef={useCallback(
                (element: HTMLElement | Window | null) =>
                    setScroller(
                        element instanceof HTMLElement ? element : null,
                    ),
                [],
            )}
            // Keep the last row and its footer mounted when scrolling past it.
            minOverscanItemCount={expanded ? { top: 1, bottom: 0 } : 0}
            increaseViewportBy={
                expanded
                    ? { top: 500, bottom: 1000 }
                    : { top: 300, bottom: 400 }
            }
            endReached={() => {
                if (!loadMoreError) {
                    loadMore();
                }
            }}
            itemsRendered={(items) => {
                for (const item of items) {
                    if (item.data) {
                        offsets.current.set(item.data.id, item.offset);
                    }
                }
            }}
        />
    );
}
