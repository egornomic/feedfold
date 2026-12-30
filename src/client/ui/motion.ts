import { useLayoutEffect, useRef, useState } from "react";

const MOTION_EXIT_MS = 140;
const REDUCED_MOTION_EXIT_MS = 200;

// A critically damped spring with a 0.32 s response for swipe releases.
const SWIPE_OMEGA = (2 * Math.PI) / 0.32;
export const swipeSpring = {
    type: "spring",
    stiffness: SWIPE_OMEGA ** 2,
    damping: 2 * SWIPE_OMEGA,
    mass: 1,
    restDelta: 0.5,
    restSpeed: 5,
} as const;

export type MotionState = "open" | "closed";

export type AnimationOrigin = { x: number; y: number };

export function triggerCenter(trigger: Element): AnimationOrigin {
    const { left, top, width, height } = trigger.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
}

export function setTriggerOrigin(
    element: HTMLElement,
    origin: AnimationOrigin | undefined,
) {
    if (!origin) {
        element.style.removeProperty("--trigger-origin");
        return;
    }

    let { left, top, width, height } = element.getBoundingClientRect();
    if (width === 0 && height === 0) {
        return;
    }
    const style = getComputedStyle(element);
    // Recover the layout position if the panel has already applied its starting transform.
    if (style.transform && style.transform !== "none") {
        const [x = 0, y = 0] = style.transformOrigin
            .split(" ")
            .map(Number.parseFloat);
        const matrix = new DOMMatrixReadOnly(style.transform);
        left -= matrix.e + x * (1 - matrix.a);
        top -= matrix.f + y * (1 - matrix.d);
    }
    element.style.setProperty(
        "--trigger-origin",
        `${origin.x - left}px ${origin.y - top}px`,
    );
}

export function interactionMotionIsInstant(): boolean {
    return document.documentElement.dataset.inputModality === "keyboard";
}

export function motionExitDuration(): number {
    if (interactionMotionIsInstant()) {
        return 0;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? REDUCED_MOTION_EXIT_MS
        : MOTION_EXIT_MS;
}

export function useMotionPresence(
    visible: boolean,
    { subtree = false }: GetAnimationsOptions = {},
) {
    const [retained, setRetained] = useState(visible);
    const ref = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        if (visible) {
            setRetained(true);
            return;
        }
        if (!retained) {
            return;
        }

        const transitions = ref.current
            ?.getAnimations({ subtree })
            .filter((animation) => animation instanceof CSSTransition);
        if (!transitions?.length) {
            setRetained(false);
            return;
        }

        let current = true;
        void Promise.allSettled(
            transitions.map((animation) => animation.finished),
        ).then(() => {
            if (current) {
                setRetained(false);
            }
        });
        return () => {
            current = false;
        };
    }, [retained, visible, subtree]);

    const state: MotionState = visible ? "open" : "closed";
    return {
        present: visible || retained,
        ref,
        state,
    };
}

// A leaving element gives its space back while it fades, so its siblings close the gap in the same
// motion instead of jumping once the fade ends.
export function collapseWhileExiting(element: HTMLElement, duration: number) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return;
    }
    element.animate(
        [
            {
                height: `${element.offsetHeight}px`,
                paddingBlock: getComputedStyle(element).paddingBlock,
            },
            { height: "0px", paddingBlock: "0px" },
        ],
        {
            duration,
            easing: "cubic-bezier(0.23, 1, 0.32, 1)",
            fill: "forwards",
        },
    );
}

export function cssTimeMilliseconds(
    styles: CSSStyleDeclaration,
    token: string,
) {
    const value = styles.getPropertyValue(token).trim();
    return Number.parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
}

// Share the CSS timing tokens with coordinated React transitions.
export function surfaceTransition(reduced: boolean, exiting = false) {
    const styles = window.getComputedStyle(document.documentElement);
    const token = reduced
        ? "--duration-reduced"
        : exiting
          ? "--duration-fast"
          : "--duration-surface";
    return {
        duration: interactionMotionIsInstant()
            ? 0
            : (cssTimeMilliseconds(styles, token) || 0) / 1000,
        ease: [0.23, 1, 0.32, 1] as const,
    };
}
