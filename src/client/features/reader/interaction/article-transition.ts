import {
    type AnimationPlaybackControls,
    animate,
    motionValue,
    useReducedMotion,
} from "motion/react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { Article } from "../../../../shared/types";
import { interactionMotionIsInstant, swipeSpring } from "../../../ui/motion";
import type { SwipeDirection } from "../../../ui/swipe";
import type {
    ArticleSummaryViewState,
    ArticleTranslationViewState,
} from "../article/article-ai-state";
import type { ArticleText } from "../article/article-content";
import type { StoryGroup } from "../article/article-format";

// Preserve what each page displayed until it leaves the swipe surface.
export interface ArticleView {
    article: Article;
    story: StoryGroup | undefined;
    contentLoaded: boolean;
    contentError: string | null;
    text: ArticleText;
    summaryState: ArticleSummaryViewState;
    translationState: ArticleTranslationViewState;
}

interface ArticleNavigation {
    canNext: boolean;
    canPrevious: boolean;
    moveArticle: (direction: 1 | -1) => Promise<boolean>;
}

function slide(view: ArticleView, x = 0, opacity = 1) {
    return { view, x: motionValue(x), opacity: motionValue(opacity) };
}

type Slide = ReturnType<typeof slide>;
type Slides = [Slide, ...Slide[]];

interface Release {
    direction: SwipeDirection;
    velocity: number;
    reduced: boolean;
}

// Only the pages still on screen participate in a swipe. The first page is
// the destination. On reversal, reuse its existing position in the strip.
export function useArticleTransition(
    view: ArticleView,
    navigation: ArticleNavigation,
    defer: boolean,
) {
    const stage = useRef<HTMLDivElement>(null);
    const [slides, setSlides] = useState<Slides>(() => [slide(view)]);
    const [pending, setPending] = useState<Release | null>(null);
    const motion = useRef<AnimationPlaybackControls | null>(null);
    const reduced = Boolean(useReducedMotion());
    const active = slides[0];
    const current = useRef(view);
    const changing = active.view.article.id !== view.article.id;
    // A shortcut can even return to the same page while a swipe waits
    // for the next body. That cancels the turn without changing slides.
    if (pending && interactionMotionIsInstant()) {
        setPending(null);
    }
    if (changing && !defer && !pending) {
        setSlides([slide(view)]);
    }

    const settle = useCallback(
        (pages: Slides, velocity: number, reduce: boolean) => {
            motion.current?.stop();
            const target = pages[0];
            const start = target.x.get();
            const finish = () => {
                motion.current = null;
                target.x.set(0);
                target.opacity.set(1);
                if (pages.length > 1) {
                    setSlides([target]);
                }
            };
            if (
                interactionMotionIsInstant() ||
                (pages.length === 1 &&
                    start === 0 &&
                    target.opacity.get() === 1)
            ) {
                finish();
                return;
            }
            const origins = pages.map((page) => ({
                page,
                x: page.x.get(),
                opacity: page.opacity.get(),
            }));
            const fade = reduce || start === 0;
            const update = (position: number) => {
                const progress = fade
                    ? position
                    : Math.min(1, Math.max(0, 1 - position / start));
                for (const { page, x, opacity } of origins) {
                    page.x.set(reduce ? 0 : x + (fade ? 0 : position - start));
                    const end = page === target ? 1 : 0.35;
                    page.opacity.set(opacity + (end - opacity) * progress);
                }
            };
            motion.current = fade
                ? animate(0, 1, {
                      duration: reduce ? 0.2 : 0.14,
                      ease: "easeOut",
                      onUpdate: update,
                      onComplete: finish,
                  })
                : animate(start, 0, {
                      ...swipeSpring,
                      velocity,
                      onUpdate: update,
                      onComplete: finish,
                  });
        },
        [],
    );

    useLayoutEffect(() => {
        const previous = current.current;
        if (!changing) {
            if (previous.article.id !== view.article.id && !pending) {
                motion.current?.stop();
                motion.current = null;
            }
            current.current = view;
            return;
        }
        if (defer || !pending) {
            return;
        }
        current.current = view;
        setPending(null);
        const width = stage.current?.clientWidth ?? 0;
        const offset = pending.direction === "next" ? width : -width;
        const returning = slides.find(
            (page) => page.view.article.id === view.article.id,
        );
        const incoming = returning
            ? { ...returning, view }
            : slide(view, pending.reduced ? 0 : active.x.get() + offset, 0.65);
        const next: Slides = [
            incoming,
            { ...active, view: previous },
            ...slides.slice(1).filter((page) => page !== returning),
        ];
        setSlides(next);
        settle(next, pending.velocity, pending.reduced);
    }, [changing, defer, view, slides, active, pending, settle]);

    useEffect(() => {
        if (reduced && motion.current) {
            settle(slides, 0, true);
        }
    }, [reduced, slides, settle]);
    useEffect(() => () => motion.current?.stop(), []);

    function startDrag() {
        motion.current?.stop();
        const x = active.x.get();
        const opacity = active.opacity.get();
        return (distance: number, width: number) => {
            if (!reduced) {
                const delta = x + distance - active.x.get();
                for (const page of slides) {
                    page.x.set(page.x.get() + delta);
                }
            }
            active.opacity.set(
                Math.max(
                    0.18,
                    opacity - Math.min(Math.abs(distance) / width, 1) * 0.18,
                ),
            );
        };
    }

    function release(direction: SwipeDirection | null, velocity = 0) {
        // If a page download delays navigation, bring the current page back
        // while we wait. A successful turn takes over from that position.
        settle(slides, velocity, reduced);
        if (
            !direction ||
            pending ||
            !(direction === "next"
                ? navigation.canNext
                : navigation.canPrevious)
        ) {
            return;
        }
        const request = { direction, velocity, reduced };
        setPending(request);
        void navigation
            .moveArticle(direction === "next" ? 1 : -1)
            .then((moved) => {
                if (!moved) {
                    setPending((current) =>
                        current === request ? null : current,
                    );
                }
            });
    }

    return {
        stage,
        reduced,
        slides,
        activeView: changing ? current.current : view,
        canNext: navigation.canNext,
        canPrevious: navigation.canPrevious,
        pending: !!pending,
        startDrag,
        release,
    };
}
