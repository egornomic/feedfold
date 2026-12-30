import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { assert } from "../../../../shared/assert";
import {
    cssTimeMilliseconds,
    interactionMotionIsInstant,
} from "../../../ui/motion";
import {
    type ArticleSwipeDirection,
    type ArticleSwipeIntent,
    articleSwipeDirection,
    articleSwipeIntent,
    articleSwipeOffset,
} from "../../reader/interaction/article-swipe";
import { reducedMotion } from "../entry-motion";
import { stories } from "./stories";

type Turn = (direction: ArticleSwipeDirection) => void;

export function usePageTurn(page: number | null, paused: boolean, turn: Turn) {
    const sheet = useRef<HTMLDivElement>(null);
    const previous = useRef(page);
    const onTurn = useEffectEvent(turn);
    useLayoutEffect(() => {
        const body = sheet.current;
        if (!body) {
            return;
        }
        if (page === null) {
            // Close on the visible frame, even halfway through a turn.
            for (const animation of body.getAnimations({ subtree: true })) {
                animation.pause();
            }
            return;
        }
        changeStory(body, previous.current, page, paused);
        previous.current = page;
        return listenToSwipes(body, paused, onTurn);
    }, [page, paused]);
    return sheet;
}

function stopSheetMotion(sheet: HTMLElement) {
    let x = 0;
    let turning = false;
    for (const animation of sheet.getAnimations({ subtree: true })) {
        if (animation instanceof CSSTransition) {
            // Only the return to center moves the sheet. Pick up where it is.
            x = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).m41;
        } else {
            turning = true;
        }
        animation.cancel();
    }
    return { x, turning };
}

function changeStory(
    sheet: HTMLElement,
    from: number | null,
    to: number,
    paused: boolean,
) {
    const { x, turning } = stopSheetMotion(sheet);
    // A second turn goes straight to the requested story.
    if (
        turning ||
        interactionMotionIsInstant() ||
        from === null ||
        from === to
    ) {
        return;
    }
    const outgoing = sheet.children[from];
    const incoming = sheet.children[to];
    // The opening paper and the unfolding plane already carry their own text.
    if (
        !outgoing ||
        !incoming ||
        sheet
            .closest(".landing-scene")
            ?.querySelector(".scene-plane, .landing-content > [inert]")
    ) {
        return;
    }

    const forward = (from + 1) % stories.length === to;
    const distance = paused || reducedMotion.matches ? 0 : forward ? 8 : -8;
    const styles = getComputedStyle(sheet);
    const timing = (token: string) => ({
        duration: cssTimeMilliseconds(styles, token),
        easing: styles.getPropertyValue("--ease-out"),
    });
    const shift = (px: number) => `translateX(${px}px)`;
    incoming.animate([{ opacity: 0, transform: shift(distance) }, {}], {
        ...timing("--duration-surface"),
        delay: cssTimeMilliseconds(styles, "--duration-ink-gap"),
        fill: "backwards",
    });
    outgoing.animate(
        {
            visibility: ["visible", "visible"],
            opacity: [1, 0],
            transform: [shift(x), shift(x - distance)],
        },
        timing("--duration-ink-exit"),
    );
}

interface Swipe {
    start: PointerEvent;
    intent: ArticleSwipeIntent;
    offset?: number;
    samples: PointerEvent[];
}

function releaseDirection(
    { start, intent, samples }: Swipe,
    end: PointerEvent,
) {
    if (intent === "vertical") {
        return null;
    }
    const first = samples[0] ?? start;
    const dx = end.clientX - first.clientX;
    // A reversal at release must not fling the paper the other way.
    const velocity =
        dx * (end.clientX - start.clientX) > 0
            ? dx / Math.max(1, end.timeStamp - first.timeStamp)
            : 0;
    return articleSwipeDirection({
        startX: start.clientX,
        startY: start.clientY,
        endX: end.clientX,
        endY: end.clientY,
        horizontalVelocity: velocity,
    });
}

function listenToSwipes(sheet: HTMLElement, paused: boolean, turn: Turn) {
    const article = sheet.closest("article");
    assert(article, "The sheet must be inside the newspaper.");
    let drag: Swipe | null = null;

    function reset() {
        if (drag?.offset !== undefined) {
            sheet.removeAttribute("data-dragging");
            sheet.style.removeProperty("transform");
        }
        drag = null;
    }

    const down = (e: PointerEvent) => {
        if (
            !e.isPrimary ||
            e.button !== 0 ||
            drag ||
            !window.getSelection()?.isCollapsed ||
            (e.target instanceof Element && e.target.closest("button,a"))
        ) {
            return;
        }
        drag = { start: e, intent: "pending", samples: [e] };
        article.setPointerCapture(e.pointerId);
    };

    function track(e: PointerEvent) {
        if (!drag || drag.start.pointerId !== e.pointerId) {
            return;
        }
        if (
            e.type === "lostpointercapture" ||
            !window.getSelection()?.isCollapsed
        ) {
            reset();
            return;
        }

        // Keep the last 100 ms of motion, or the last point before a pause.
        const { start, samples } = drag;
        const cutoff = e.timeStamp - 100;
        while (samples.length > 1 && (samples[0]?.timeStamp ?? 0) < cutoff) {
            samples.shift();
        }
        if (e.type === "pointerup") {
            const direction = releaseDirection(drag, e);
            reset();
            if (direction) {
                turn(direction);
            }
            return;
        }
        samples.push(e);
        const x = e.clientX - start.clientX;
        if (drag.intent === "pending") {
            drag.intent = articleSwipeIntent(x, e.clientY - start.clientY);
        }
        if (
            drag.intent !== "horizontal" ||
            paused ||
            reducedMotion.matches ||
            interactionMotionIsInstant()
        ) {
            return;
        }
        if (drag.offset === undefined) {
            drag.offset = stopSheetMotion(sheet).x;
            sheet.setAttribute("data-dragging", "");
        }
        const offset = articleSwipeOffset(x, sheet.clientWidth * 0.08, false);
        sheet.style.transform = `translateX(${drag.offset + offset}px)`;
    }

    function interrupt() {
        if (interactionMotionIsInstant()) {
            reset();
            stopSheetMotion(sheet);
        }
    }

    const controller = new AbortController();
    const options = { signal: controller.signal };
    article.addEventListener("pointerdown", down, options);
    article.addEventListener("pointermove", track, options);
    article.addEventListener("pointerup", track, options);
    article.addEventListener("lostpointercapture", track, options);
    document.addEventListener("keydown", interrupt, options);
    return () => {
        controller.abort();
        reset();
    };
}
