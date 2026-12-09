import {
    animate,
    type PanInfo,
    useMotionValue,
    useReducedMotion,
} from "motion/react";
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
                !enabled ||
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
            position.stop();
            springTarget.current = null;
            if (base !== 0 || baseOpacity !== 1) {
                renderPosition(base, baseOpacity);
            }
            gesture.current = {
                pointerId: event.pointerId,
                intent: "pending",
                base,
                baseOpacity,
                offset: base,
            };
        },
        [enabled, open, position, renderPosition],
    );

    const onPan = useCallback(
        (event: PointerEvent, info: PanInfo) => {
            const current = gesture.current;
            const drawer = drawerRef.current;
            if (!current || !drawer || current.pointerId !== event.pointerId) {
                return;
            }
            if (current.intent === "pending") {
                current.intent = articleSwipeIntent(
                    info.offset.x,
                    info.offset.y,
                );
                if (current.intent === "vertical") {
                    settle(true, 0);
                }
            }
            if (current.intent !== "horizontal") {
                return;
            }
            const width = drawer.offsetWidth;
            current.offset = drawerSwipeOffset(
                current.base,
                info.offset.x,
                width,
            );
            renderPosition(
                current.offset,
                current.baseOpacity + (current.offset - current.base) / width,
            );
        },
        [renderPosition, settle],
    );

    const onPanEnd = useCallback(
        (event: PointerEvent, info: PanInfo) => {
            const current = gesture.current;
            const drawer = drawerRef.current;
            if (!current || !drawer || current.pointerId !== event.pointerId) {
                return;
            }
            const dismiss =
                current.intent === "horizontal" &&
                event.type !== "pointercancel" &&
                drawerSwipeDismisses(
                    current.offset,
                    info.velocity.x,
                    drawer.offsetWidth,
                );
            settle(!dismiss, info.velocity.x);
            if (dismiss) {
                onDismiss();
            }
        },
        [onDismiss, settle],
    );

    const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
        const current = gesture.current;
        if (
            current?.pointerId === event.pointerId &&
            current.intent !== "horizontal"
        ) {
            settle(true, 0);
        }
    };

    const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
        if (gesture.current?.pointerId === event.pointerId) {
            settle(true, 0);
        }
    };

    return {
        drawerRef,
        scrimRef,
        onPointerDown,
        onPointerUp,
        onPointerCancel,
        onPan,
        onPanEnd,
    };
}
