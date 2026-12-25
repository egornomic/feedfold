import type { PanInfo } from "motion/react";
import {
    type MouseEvent,
    type PointerEvent as ReactPointerEvent,
    type Touch,
    type TouchEvent,
    useLayoutEffect,
    useRef,
} from "react";
import {
    type ArticleSwipeIntent,
    articleSwipeDirection,
    articleSwipeDownAction,
    articleSwipeIntent,
    articleSwipeOffset,
} from "./article-swipe";
import type { useArticleTransition } from "./article-transition";

const INTERACTIVE =
    "a, button, input, select, textarea, summary, video, audio, iframe, " +
    "pre, dialog, .article-table-scroll, [contenteditable], " +
    "[data-image-lightbox-trigger]";
const SWIPE_SURFACE =
    "video, [data-article-swipe-surface], [data-image-lightbox-trigger]";
const VIDEO_CONTROL_INSET = 64;

interface Drag {
    pointerId: number;
    startX: number;
    startY: number;
    intent: ArticleSwipeIntent;
    onMedia: boolean;
    move: (distance: number, width: number) => void;
}

export function useArticleGestures(
    {
        activeView,
        stage,
        pending,
        startDrag,
        release,
    }: ReturnType<typeof useArticleTransition>,
    canPrevious: boolean,
    canNext: boolean,
    pullFullText: (() => void) | undefined,
) {
    const drag = useRef<Drag | null>(null);
    const pull = useRef<Touch | null>(null);
    const suppressClick = useRef(false);
    const id = activeView.article.id;
    // biome-ignore lint/correctness/useExhaustiveDependencies: a keyboard turn cancels any touch on the previous article.
    useLayoutEffect(() => {
        drag.current = null;
        pull.current = null;
    }, [id]);

    function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
        if (event.pointerType !== "touch" || !event.isPrimary || pending) {
            return;
        }
        drag.current = null;
        suppressClick.current = false;
        const target = event.target instanceof Element ? event.target : null;
        const media = target?.closest(SWIPE_SURFACE);
        if (
            (target?.closest(INTERACTIVE) && !media) ||
            !window.getSelection()?.isCollapsed
        ) {
            return;
        }
        // Native controls retarget touches to the video.
        if (media instanceof HTMLVideoElement && media.controls) {
            const bounds = media.getBoundingClientRect();
            if (
                event.clientY < bounds.top + VIDEO_CONTROL_INSET ||
                event.clientY >= bounds.bottom - VIDEO_CONTROL_INSET
            ) {
                return;
            }
        }
        drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            intent: "pending",
            onMedia: Boolean(media),
            move: startDrag(),
        };
    }

    function cancel() {
        if (drag.current) {
            drag.current = null;
            release(null);
        }
    }

    function onPan(event: PointerEvent, { offset }: PanInfo) {
        const start = drag.current;
        if (!start || event.pointerId !== start.pointerId || !stage.current) {
            return;
        }
        if (start.intent === "pending") {
            start.intent = articleSwipeIntent(offset.x, offset.y);
        }
        if (start.intent !== "horizontal") {
            return;
        }
        if (!window.getSelection()?.isCollapsed) {
            cancel();
            return;
        }
        const width = stage.current.clientWidth;
        start.move(
            articleSwipeOffset(
                offset.x,
                width,
                offset.x < 0 ? canNext : canPrevious,
            ),
            width,
        );
    }

    function onPanEnd(event: PointerEvent, { velocity }: PanInfo) {
        const start = drag.current;
        if (
            !start ||
            event.pointerId !== start.pointerId ||
            start.intent !== "horizontal"
        ) {
            return;
        }
        drag.current = null;
        if (start.onMedia) {
            suppressClick.current = true;
            window.setTimeout(() => {
                suppressClick.current = false;
            }, 0);
        }
        const direction =
            event.type === "pointercancel"
                ? null
                : articleSwipeDirection({
                      ...start,
                      endX: event.clientX,
                      endY: event.clientY,
                      horizontalVelocity: velocity.x / 1000,
                  });
        release(direction, velocity.x);
    }

    function onTouchStart(event: TouchEvent<HTMLElement>) {
        pull.current = null;
        if (
            !pullFullText ||
            pending ||
            event.touches.length !== 1 ||
            (event.target instanceof Element &&
                event.target.closest(INTERACTIVE))
        ) {
            return;
        }
        const surface = stage.current?.querySelector(
            ".article-swipe-layer.is-active",
        );
        if (surface && surface.scrollTop <= 1) {
            pull.current = event.touches.item(0);
        }
    }

    function onTouchEnd(event: TouchEvent<HTMLElement>) {
        const start = pull.current;
        pull.current = null;
        if (!start || !pullFullText) {
            return;
        }
        const touch = Array.from(event.changedTouches).find(
            (candidate) => candidate.identifier === start.identifier,
        );
        if (
            touch &&
            articleSwipeDownAction({
                startX: start.clientX,
                startY: start.clientY,
                endX: touch.clientX,
                endY: touch.clientY,
            })
        ) {
            pullFullText();
        }
    }

    return {
        onPointerDown,
        onPan,
        onPanEnd,
        onPointerCancel: cancel,
        onPointerUp: () => {
            if (drag.current?.intent !== "horizontal") {
                cancel();
            }
        },
        onTouchStart,
        onTouchEnd,
        onTouchCancel: () => {
            pull.current = null;
        },
        onClickCapture(event: MouseEvent<HTMLElement>) {
            if (
                suppressClick.current &&
                event.target instanceof Element &&
                event.target.closest(SWIPE_SURFACE)
            ) {
                suppressClick.current = false;
                event.preventDefault();
                event.stopPropagation();
            }
        },
    };
}
