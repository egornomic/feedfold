import { animate, type PanInfo, useMotionValue } from "motion/react";
import {
    type KeyboardEvent,
    type MouseEvent,
    type PointerEvent as ReactPointerEvent,
    type Touch,
    type TouchEvent,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { surfaceTransition, swipeSpring } from "../../../ui/motion";
import {
    MINIMUM_SWIPE_DISTANCE,
    pullOffset,
    type SwipeIntent,
    swipeDirection,
    swipeIntent,
    swipeOffset,
} from "../../../ui/swipe";
import type { useArticleTransition } from "./article-transition";

const SCROLLABLE =
    "pre, .katex-display, .article-table-scroll, .article-summary-table-scroll";
const INTERACTIVE =
    "a, button, input, select, textarea, summary, video, audio, iframe, " +
    "dialog, [contenteditable], [data-image-lightbox-trigger], " +
    SCROLLABLE;
const SWIPE_SURFACE =
    "video, [data-article-swipe-surface], [data-image-lightbox-trigger]";
const VIDEO_CONTROL_INSET = 64;

interface Drag {
    pointerId: number;
    startX: number;
    startY: number;
    intent: SwipeIntent;
    onMedia: boolean;
    move: (distance: number, width: number) => void;
}

export function useArticleGestures(
    {
        canNext,
        canPrevious,
        activeView,
        stage,
        pending,
        reduced,
        startDrag,
        release,
    }: ReturnType<typeof useArticleTransition>,
    pullFullText: (() => void) | undefined,
) {
    const drag = useRef<Drag | null>(null);
    const pull = useRef<Touch | null>(null);
    const pullY = useMotionValue(0);
    const [pullState, setPullState] = useState<"idle" | "pulling" | "ready">(
        "idle",
    );
    const suppressClick = useRef(false);
    const id = activeView.article.id;
    // biome-ignore lint/correctness/useExhaustiveDependencies: a keyboard turn cancels any touch on the previous article.
    useLayoutEffect(() => {
        drag.current = null;
        pull.current = null;
        pullY.jump(0);
        setPullState("idle");
    }, [id, pullY]);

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
            start.intent = swipeIntent(offset.x, offset.y);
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
            swipeOffset(offset.x, width, offset.x < 0 ? canNext : canPrevious),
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
                : swipeDirection({
                      ...start,
                      endX: event.clientX,
                      endY: event.clientY,
                      horizontalVelocity: velocity.x / 1000,
                  });
        release(direction, velocity.x);
    }

    function resetPull() {
        pull.current = null;
        if (pullY.get() && !pullY.isAnimating()) {
            // Limit the return speed so a fast reversal stops at the top.
            const maxSpeed = pullY.get() * Math.sqrt(swipeSpring.stiffness);
            animate(pullY, 0, {
                ...(reduced ? surfaceTransition(true) : swipeSpring),
                velocity: Math.max(
                    -maxSpeed,
                    Math.min(maxSpeed, pullY.getVelocity()),
                ),
                onComplete: () => setPullState("idle"),
            });
        }
    }

    function onTouchStart(event: TouchEvent<HTMLElement>) {
        resetPull();
        setPullState("idle");
        if (
            !pullFullText ||
            pending ||
            event.touches.length !== 1 ||
            !window.getSelection()?.isCollapsed ||
            !(event.target instanceof Element) ||
            event.target.closest(INTERACTIVE)
        ) {
            return;
        }
        const surface = event.target.closest(".article-swipe-layer.is-active");
        if (surface && surface.scrollTop <= 1) {
            pull.current = event.touches.item(0);
        }
    }

    function currentPull(event: TouchEvent<HTMLElement>) {
        const start = pull.current;
        const touch = event.changedTouches.item(0);
        if (!start || !touch || touch.identifier !== start.identifier) {
            return 0;
        }
        return pullOffset(
            touch.clientX - start.clientX,
            touch.clientY - start.clientY,
        );
    }

    function onTouchMove(event: TouchEvent<HTMLElement>) {
        if (!pull.current) {
            return;
        }
        const offset = currentPull(event);
        // A second pull catches the returning page where the two meet.
        if (pullY.isAnimating() && offset < pullY.get()) {
            return;
        }
        pullY.stop();
        pullY.set(offset);
        const next =
            offset >= MINIMUM_SWIPE_DISTANCE
                ? "ready"
                : offset > 0
                  ? "pulling"
                  : "idle";
        if (next !== pullState) {
            setPullState(next);
        }
    }

    function onTouchEnd(event: TouchEvent<HTMLElement>) {
        const ready = currentPull(event) >= MINIMUM_SWIPE_DISTANCE;
        resetPull();
        if (ready) {
            pullFullText?.();
        }
    }

    return {
        pullY,
        pullState,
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
        onTouchMove,
        onTouchEnd,
        onTouchCancel: resetPull,
        onKeyDown(event: KeyboardEvent<HTMLElement>) {
            // Keep native scrolling and playback out of the reader shortcuts.
            const { key, target } = event;
            const arrow = key === "ArrowLeft" || key === "ArrowRight";
            if (
                (target instanceof HTMLMediaElement &&
                    (arrow || key === " ")) ||
                (arrow &&
                    target instanceof Element &&
                    target.closest(SCROLLABLE))
            ) {
                event.stopPropagation();
            }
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
