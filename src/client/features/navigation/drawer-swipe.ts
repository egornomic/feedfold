import { animate, useMotionValue, useReducedMotion } from "motion/react";
import {
    type PointerEvent as ReactPointerEvent,
    useCallback,
    useLayoutEffect,
    useRef,
} from "react";
import { swipeSpring } from "../../ui/motion.js";
import {
    type ArticleSwipeIntent,
    articleSwipeIntent,
    articleSwipeOffset,
} from "../reader/interaction/article-swipe.js";

const DISMISS_DISTANCE_RATIO = 0.4;
const DISMISS_VELOCITY = 500;
const RELEASE_VELOCITY_WINDOW_MS = 60;
const VELOCITY_SAMPLE_WINDOW_MS = 100;

/** Where the drawer sits for a drag that starts at `base` and has moved `distance`. */
export function drawerSwipeOffset(
    base: number,
    distance: number,
    width: number,
): number {
    const offset = base + distance;
    // The open position is the edge: dragging further outward only stretches.
    return offset < 0
        ? Math.max(offset, -width)
        : articleSwipeOffset(offset, width, false);
}

/** A drawer closes after a long drag or a quick flick back toward the edge it came from. */
export function drawerSwipeDismisses(
    offset: number,
    velocity: number,
    width: number,
): boolean {
    return (
        offset <= -width * DISMISS_DISTANCE_RATIO ||
        (offset < 0 && velocity <= -DISMISS_VELOCITY)
    );
}

interface DrawerGesture {
    pointerId: number;
    intent: ArticleSwipeIntent;
    base: number;
    baseOpacity: number;
    offset: number;
    startX: number;
    startY: number;
    samples: { x: number; time: number }[];
}

export function useDrawerSwipe(
    open: boolean,
    enabled: boolean,
    onDismiss: () => void,
) {
    const drawerRef = useRef<HTMLElement>(null);
    const scrimRef = useRef<HTMLButtonElement>(null);
    const gesture = useRef<DrawerGesture | null>(null);
    const springTarget = useRef<boolean | null>(null);
    const position = useMotionValue(0);
    const reduced = useReducedMotion();

    const clearStyles = useCallback(() => {
        drawerRef.current?.style.removeProperty("transform");
        drawerRef.current?.style.removeProperty("transition");
        scrimRef.current?.style.removeProperty("opacity");
        scrimRef.current?.style.removeProperty("transition");
    }, []);

    const renderPosition = useCallback((x: number, opacity: number) => {
        const drawer = drawerRef.current;
        const scrim = scrimRef.current;
        if (drawer && scrim) {
            drawer.style.transition = "none";
            drawer.style.transform = `translateX(${x}px)`;
            scrim.style.transition = "none";
            scrim.style.opacity = String(Math.max(0, Math.min(1, opacity)));
        }
    }, []);

    const settle = useCallback(
        (targetOpen: boolean, velocity: number) => {
            const drawer = drawerRef.current;
            const scrim = scrimRef.current;
            gesture.current = null;
            if (!drawer || !scrim || !drawer.style.transform) {
                return;
            }
            const start = new DOMMatrixReadOnly(
                getComputedStyle(drawer).transform,
            ).m41;
            const opacity = Number(getComputedStyle(scrim).opacity);
            const end = targetOpen ? 0 : -drawer.offsetWidth;
            position.jump(start);
            if (reduced || start === end) {
                springTarget.current = null;
                clearStyles();
                return;
            }
            springTarget.current = targetOpen;
            void animate(position, end, {
                ...swipeSpring,
                velocity,
                onUpdate: (x) => {
                    const progress = (x - start) / (end - start);
                    renderPosition(
                        x,
                        opacity + ((targetOpen ? 1 : 0) - opacity) * progress,
                    );
                },
                onComplete: () => {
                    springTarget.current = null;
                    clearStyles();
                },
            });
        },
        [clearStyles, position, reduced, renderPosition],
    );

    useLayoutEffect(() => {
        if (
            springTarget.current !== null &&
            (reduced || springTarget.current !== open)
        ) {
            settle(open, position.getVelocity());
        } else if (gesture.current && (!open || !enabled)) {
            settle(open, 0);
        }
    }, [enabled, open, position, reduced, settle]);

    const onPointerDown = useCallback(
        (event: ReactPointerEvent<HTMLElement>) => {
            const drawer = drawerRef.current;
            const scrim = scrimRef.current;
            if (
                !open ||
                !event.isPrimary ||
                event.pointerType !== "touch" ||
                !drawer ||
                !scrim
            ) {
                return;
            }
            const base = new DOMMatrixReadOnly(
                getComputedStyle(drawer).transform,
            ).m41;
            const baseOpacity = Number(getComputedStyle(scrim).opacity);
            if (enabled) {
                position.stop();
                springTarget.current = null;
                if (base !== 0 || baseOpacity !== 1) {
                    renderPosition(base, baseOpacity);
                }
            }
            // Record the contact even if the previous feed drag is still clearing.
            gesture.current = {
                pointerId: event.pointerId,
                intent: "pending",
                base,
                baseOpacity,
                offset: base,
                startX: event.clientX,
                startY: event.clientY,
                samples: [{ x: event.clientX, time: event.timeStamp }],
            };
        },
        [enabled, open, position, renderPosition],
    );

    const onPointerMove = useCallback(
        (event: ReactPointerEvent<HTMLElement>) => {
            const current = gesture.current;
            const drawer = drawerRef.current;
            if (
                !enabled ||
                !current ||
                !drawer ||
                current.pointerId !== event.pointerId
            ) {
                return;
            }
            const distance = event.clientX - current.startX;
            if (current.intent === "pending") {
                current.intent = articleSwipeIntent(
                    distance,
                    event.clientY - current.startY,
                );
                if (current.intent === "vertical") {
                    settle(true, 0);
                }
            }
            if (current.intent !== "horizontal") {
                return;
            }
            // Use the time of the input, even if the browser paints the move later.
            const samples = current.samples;
            if (samples.at(-1)?.x !== event.clientX) {
                const cutoff = event.timeStamp - VELOCITY_SAMPLE_WINDOW_MS;
                while (
                    samples.length > 1 &&
                    (samples[0]?.time ?? Infinity) < cutoff
                ) {
                    samples.shift();
                }
                samples.push({ x: event.clientX, time: event.timeStamp });
            }
            const width = drawer.offsetWidth;
            current.offset = drawerSwipeOffset(current.base, distance, width);
            renderPosition(
                current.offset,
                current.baseOpacity + (current.offset - current.base) / width,
            );
        },
        [enabled, renderPosition, settle],
    );

    const onPointerUp = useCallback(
        (event: ReactPointerEvent<HTMLElement>) => {
            const current = gesture.current;
            const drawer = drawerRef.current;
            if (!current || !drawer || current.pointerId !== event.pointerId) {
                return;
            }
            const first = current.samples[0];
            const last = current.samples.at(-1);
            const velocity =
                first &&
                last &&
                last.time > first.time &&
                event.timeStamp - last.time <= RELEASE_VELOCITY_WINDOW_MS
                    ? ((last.x - first.x) * 1000) / (last.time - first.time)
                    : 0;
            const dismiss =
                current.intent === "horizontal" &&
                drawerSwipeDismisses(
                    current.offset,
                    velocity,
                    drawer.offsetWidth,
                );
            settle(!dismiss, velocity);
            if (dismiss) {
                onDismiss();
            }
        },
        [onDismiss, settle],
    );

    const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
        if (gesture.current?.pointerId === event.pointerId) {
            settle(true, 0);
        }
    };

    return {
        drawerRef,
        scrimRef,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel,
    };
}
