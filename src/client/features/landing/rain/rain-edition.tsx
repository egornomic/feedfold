import {
    ArrowLeft,
    ArrowRight,
    AudioLines,
    BookOpen,
    Pause,
    Play,
    X,
} from "lucide-react";
import {
    type ReactNode,
    type Ref,
    useCallback,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { appUrl } from "../../../api/api-contract";
import { BrandIdentity } from "../../../ui/brand";
import { LegalLinks } from "../../../ui/legal-links";
import {
    interactionMotionIsInstant,
    useMotionPresence,
} from "../../../ui/motion";
import {
    type ArticleSwipeIntent,
    articleSwipeDirection,
    articleSwipeIntent,
    articleSwipeOffset,
} from "../../reader/interaction/article-swipe";
import type { Geometry } from "./drawing";
import {
    cover,
    type Edition,
    openStory,
    type PageAction,
    stories,
    turnPage,
} from "./edition";
import { PocketEdition } from "./pocket";
import { ReaderArt } from "./reader-art";
import "../homepage.css";
import { mountScene, type SceneState } from "./scene";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

const demo = document.querySelector<HTMLMetaElement>(
    'meta[name="feedfold-demo"]',
)?.content;
const isPoster = () =>
    location.hash === "#poster" && location.pathname === appUrl("/");

function demoLink(path = "") {
    if (import.meta.env.DEV) {
        return appUrl(`/${path}${path.includes("?") ? "&" : "?"}data=demo`);
    }
    return demo ? appUrl(demo + path) : undefined;
}

function focusOnKeyboard(element: HTMLElement | null) {
    if (interactionMotionIsInstant()) {
        element?.focus({ preventScroll: true });
    }
}

function stopSheetMotion(sheet: HTMLElement) {
    // Keep the release point when a swipe or a new drag takes over.
    const x = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).m41;
    const animations = sheet.getAnimations({ subtree: true });
    for (const animation of animations) {
        animation.cancel();
    }
    // Only the sheet's return to center uses a CSS transition.
    const turning = animations.some(
        (animation) => !(animation instanceof CSSTransition),
    );
    return { x, turning };
}

function swipeVelocity(
    samples: { x: number; time: number }[],
    event: PointerEvent,
) {
    const cutoff = event.timeStamp - 100;
    while (samples.length > 1 && (samples[0]?.time ?? Infinity) < cutoff) {
        samples.shift();
    }
    samples.push({ x: event.clientX, time: event.timeStamp });
    const first = samples[0];
    return first
        ? (event.clientX - first.x) / Math.max(1, event.timeStamp - first.time)
        : 0;
}

function changeStory(
    sheet: HTMLElement,
    from: number,
    to: number,
    paused: boolean,
) {
    const { x, turning } = stopSheetMotion(sheet);
    const outgoing = sheet.children[from];
    const incoming = sheet.children[to];
    // A second turn goes straight to the requested story. The opening paper
    // and the unfolding plane already carry their own text.
    if (
        from === to ||
        turning ||
        !outgoing ||
        !incoming ||
        interactionMotionIsInstant() ||
        sheet
            .closest(".rain-scene")
            ?.querySelector(".rain-flight, .rain-copy > [inert]")
    ) {
        return;
    }

    const forward = (from + 1) % stories.length === to;
    const distance = paused || reducedMotion.matches ? 0 : forward ? 8 : -8;
    const styles = getComputedStyle(sheet);
    const timing = (token: string) => ({
        duration: Number.parseFloat(styles.getPropertyValue(token)),
        easing: styles.getPropertyValue("--ease-out"),
    });
    const shift = (px: number) => `translateX(${px}px)`;
    return [
        incoming.animate([{ opacity: 0, transform: shift(distance) }, {}], {
            ...timing("--duration-surface"),
            delay:
                paused || reducedMotion.matches
                    ? 0
                    : Number.parseFloat(
                          styles.getPropertyValue("--duration-ink-gap"),
                      ),
            fill: "backwards",
        }),
        outgoing.animate(
            {
                visibility: ["visible", "visible"],
                opacity: [1, 0],
                transform: [shift(x), shift(x - distance)],
            },
            timing("--duration-fast"),
        ),
    ];
}

function Newspaper({
    edition,
    paused,
    ref,
    turn,
}: {
    edition: Edition;
    paused: boolean;
    ref: Ref<HTMLElement>;
    turn: (action: PageAction) => void;
}) {
    const sheet = useRef<HTMLDivElement>(null);
    const pageMotion = useRef<Animation[]>([]);
    const start = useRef<{
        event: PointerEvent;
        intent: ArticleSwipeIntent;
        offset: number;
        samples: { x: number; time: number }[];
    } | null>(null);
    const index = edition.page ?? 0;
    const resetSwipe = useCallback(() => {
        start.current = null;
        sheet.current?.removeAttribute("data-dragging");
        sheet.current?.style.removeProperty("transform");
    }, []);
    const previous = useRef(index);
    useLayoutEffect(() => {
        const from = previous.current;
        previous.current = index;
        const body = sheet.current;
        resetSwipe();
        if (body) {
            pageMotion.current = changeStory(body, from, index, paused) ?? [];
        }
    }, [index, paused, resetSwipe]);
    useLayoutEffect(() => {
        function finishOnKeyboard() {
            if (interactionMotionIsInstant()) {
                for (const animation of pageMotion.current) {
                    animation.cancel();
                }
                pageMotion.current = [];
                if (start.current) {
                    resetSwipe();
                }
            }
        }
        document.addEventListener("keydown", finishOnKeyboard);
        return () => document.removeEventListener("keydown", finishOnKeyboard);
    }, [resetSwipe]);
    const story = stories[index];
    const last = !edition.unread.length;
    if (!story) {
        return null;
    }
    const href = demoLink(story.demoPath);
    return (
        <article
            aria-label="The Rain Edition"
            ref={ref}
            tabIndex={-1}
            className="rain-issue"
            onPointerDown={(e) => {
                if (
                    !e.isPrimary ||
                    e.button !== 0 ||
                    start.current ||
                    !window.getSelection()?.isCollapsed ||
                    (e.target instanceof Element &&
                        e.target.closest("button,a"))
                ) {
                    return;
                }
                start.current = {
                    event: e.nativeEvent,
                    intent: "pending",
                    offset: 0,
                    samples: [{ x: e.clientX, time: e.timeStamp }],
                };
                e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
                const drag = start.current;
                const body = sheet.current;
                if (drag?.event.pointerId !== e.pointerId || !body) {
                    return;
                }
                if (!window.getSelection()?.isCollapsed) {
                    resetSwipe();
                    return;
                }
                const x = e.clientX - drag.event.clientX;
                swipeVelocity(drag.samples, e.nativeEvent);
                if (drag.intent === "pending") {
                    drag.intent = articleSwipeIntent(
                        x,
                        e.clientY - drag.event.clientY,
                    );
                }
                if (
                    drag.intent !== "horizontal" ||
                    paused ||
                    reducedMotion.matches ||
                    interactionMotionIsInstant()
                ) {
                    return;
                }
                if (!body.hasAttribute("data-dragging")) {
                    drag.offset = stopSheetMotion(body).x;
                    body.setAttribute("data-dragging", "");
                }
                const offset = articleSwipeOffset(
                    x,
                    body.clientWidth * 0.08,
                    false,
                );
                body.style.transform = `translateX(${drag.offset + offset}px)`;
            }}
            onPointerUp={(e) => {
                const drag = start.current;
                if (drag?.event.pointerId !== e.pointerId) {
                    return;
                }
                resetSwipe();
                if (
                    drag.intent === "vertical" ||
                    !window.getSelection()?.isCollapsed
                ) {
                    return;
                }
                const down = drag.event;
                const velocity = swipeVelocity(drag.samples, e.nativeEvent);
                const direction = articleSwipeDirection({
                    startX: down.clientX,
                    startY: down.clientY,
                    endX: e.clientX,
                    endY: e.clientY,
                    horizontalVelocity:
                        Math.sign(velocity) ===
                        Math.sign(e.clientX - down.clientX)
                            ? velocity
                            : 0,
                });
                if (direction) {
                    turn(direction);
                }
            }}
            onLostPointerCapture={(e) => {
                if (start.current?.event.pointerId === e.pointerId) {
                    resetSwipe();
                }
            }}
        >
            <header>
                The Rain Edition
                <button
                    type="button"
                    aria-label="Close paper"
                    onClick={() => turn("close")}
                >
                    <X aria-hidden="true" />
                </button>
            </header>
            <div className="rain-marks" aria-hidden="true">
                {stories.map((item, i) => (
                    <span
                        key={item.feature}
                        className={
                            edition.read.includes(i) ? "read" : undefined
                        }
                    />
                ))}
            </div>
            <div
                ref={sheet}
                className="rain-sheet"
                aria-live="polite"
                aria-atomic="true"
            >
                {/* All pages share one grid cell so the controls stay put as the text wraps. */}
                {stories.map((item, i) => (
                    <div
                        key={item.feature}
                        inert={i !== index}
                        aria-hidden={i !== index}
                    >
                        <h2>{item.feature}</h2>
                        <p>{item.text}</p>
                    </div>
                ))}
            </div>
            <footer>
                {href ? <a href={href}>Open demo ↗</a> : <span>feedfold</span>}
                <div className="rain-pages">
                    <button
                        type="button"
                        aria-label="Previous article"
                        aria-keyshortcuts="k ArrowLeft"
                        onClick={() => turn("previous")}
                    >
                        <ArrowLeft aria-hidden="true" />
                    </button>
                    <span>
                        {String(index + 1).padStart(2, "0")} / {stories.length}
                    </span>
                    <button
                        type="button"
                        aria-label={
                            last ? "Finish this edition" : "Next article"
                        }
                        aria-keyshortcuts="j ArrowRight"
                        onClick={() => turn("next")}
                    >
                        {last ? "Finish" : <ArrowRight aria-hidden="true" />}
                    </button>
                </div>
            </footer>
        </article>
    );
}

export default function RainEdition({
    layout,
    blocked,
    pending = false,
    children,
}: {
    layout: Geometry;
    blocked: boolean;
    pending?: boolean;
    children: ReactNode;
}) {
    const root = useRef<HTMLDivElement>(null);
    const scene = useRef<ReturnType<typeof mountScene> | null>(null);
    const reader = useRef<HTMLButtonElement>(null);
    const back = useRef<HTMLButtonElement>(null);
    const brand = useRef<HTMLButtonElement>(null);
    const clues = useRef<HTMLButtonElement>(null);
    const pocket = useRef<HTMLButtonElement>(null);
    const returnTo = useRef<HTMLElement | null>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const [proofOpen, setProofOpen] = useState(false);
    const [motion, setMotion] = useState<"playing" | "system" | "paused">(
        reducedMotion.matches ? "system" : "playing",
    );
    const paused = motion !== "playing";
    const [night, setNight] = useState(false);
    const [sound, setSound] = useState(false);
    const [notes, setNotes] = useState(false);
    const [poster, setPoster] = useState(isPoster);
    const [edition, setEdition] = useState(cover);
    const { finished } = edition;
    const reading = edition.page !== null;
    const front = useMotionPresence(!reading);
    const inside = useMotionPresence(reading);
    const [closing, setClosing] = useState(edition);
    const state: SceneState = {
        layout,
        edition,
        night,
        sound,
        notes: notes && !blocked,
        paused: paused || proofOpen,
        poster: poster && !blocked,
        blocked: blocked || pending || proofOpen,
    };
    const demoUrl = demoLink();

    function illustration(active: boolean) {
        if (active) {
            const focus = document.activeElement;
            returnTo.current =
                focus instanceof HTMLElement && root.current?.contains(focus)
                    ? focus
                    : null;
            setNotes(false);
        }
        setPoster(active);
        if (location.pathname === appUrl("/")) {
            const url = new URL(location.href);
            url.hash = active ? "poster" : "";
            history.replaceState(history.state, "", url);
        }
    }
    function turn(action: PageAction) {
        if (poster) {
            illustration(false);
        }
        const next = turnPage(edition, action);
        if (next.finished !== finished) {
            setNight(false);
        }
        if (next.page === null) {
            if (reading) {
                setClosing(edition);
            }
            focusOnKeyboard(reader.current);
        }
        setEdition(next);
    }
    function showProof() {
        dialog.current?.showModal();
    }
    function toggleMotion() {
        setMotion((current) => (current === "playing" ? "paused" : "playing"));
    }

    const letters = useRef("");
    const keydown = useEffectEvent((e: KeyboardEvent) => {
        if (
            state.blocked ||
            e.ctrlKey ||
            e.metaKey ||
            e.altKey ||
            e.repeat ||
            e.isComposing ||
            e.defaultPrevented
        ) {
            return;
        }
        const k = e.key.toLowerCase();
        if (k === "escape" && scene.current?.cancelFlight()) {
            return;
        }
        if (k.length === 1) {
            letters.current = (letters.current + k).slice(-4);
        }
        if (letters.current === "fold") {
            letters.current = "";
            scene.current?.flock();
        } else if (k === "p" || (k === "escape" && poster)) {
            illustration(!poster);
        } else if (k === "m") {
            setSound((on) => !on);
        } else if (k === "?" || (k === "escape" && notes)) {
            if (poster) {
                illustration(false);
            }
            if (document.activeElement === pocket.current) {
                clues.current?.focus({ preventScroll: true });
            }
            setNotes(!notes);
        } else if (k === "z") {
            showProof();
        } else if (k === "b") {
            scene.current?.sail();
        } else if (k === "escape" && reading) {
            turn("close");
        } else if (["j", "k", "arrowleft", "arrowright"].includes(k)) {
            e.preventDefault();
            turn(k === "k" || k === "arrowleft" ? "previous" : "next");
        } else if (/^[1-7]$/.test(k)) {
            scene.current?.strike(Number(k) - 1);
        } else if (
            k === " " &&
            !(e.target instanceof Element && e.target.closest("button,a"))
        ) {
            e.preventDefault();
            toggleMotion();
        }
    });

    const create = useEffectEvent((element: HTMLElement) =>
        mountScene(element, state, {
            read: (index) => setEdition((current) => openStory(current, index)),
            night: () => setNight((on) => !on),
            uncover: () => illustration(false),
        }),
    );
    useLayoutEffect(() => {
        if (!root.current) {
            return;
        }
        const instance = create(root.current);
        scene.current = instance;
        const options = { signal: instance.signal };
        document.addEventListener("keydown", keydown, options);
        reducedMotion.addEventListener(
            "change",
            (e) =>
                setMotion((current) =>
                    current === "paused"
                        ? current
                        : e.matches
                          ? "system"
                          : "playing",
                ),
            options,
        );
        window.addEventListener(
            "hashchange",
            () => setPoster(isPoster()),
            options,
        );
        return () => {
            instance.dispose();
            scene.current = null;
        };
    }, []);
    useLayoutEffect(() => {
        scene.current?.update(state);
    });
    useLayoutEffect(() => {
        // Tab can uncover a control while the poster is still rolling down.
        // Keep focus on the control the reader just reached.
        if (
            !poster &&
            document.activeElement?.closest(".rain-copy, .rain-foot")
        ) {
            return;
        }
        const previous = returnTo.current;
        const target = poster
            ? back.current
            : previous?.isConnected
              ? previous
              : (root.current?.querySelector("article") ?? brand.current);
        focusOnKeyboard(target);
    }, [poster]);

    const musicLabel = sound ? "Mute sound" : "Listen to the rain";
    const motionLabel = paused ? "Resume motion" : "Pause motion";
    const MotionIcon = paused ? Play : Pause;
    const readerLabel = finished
        ? "Read this edition again"
        : reading
          ? "Close the blue newspaper"
          : "Open the reader’s blue newspaper";
    return (
        <div
            className="homepage"
            data-paused={paused}
            inert={blocked}
            aria-hidden={blocked}
        >
            <div className="rain-scene" ref={root} data-night={night}>
                <div aria-hidden="true">
                    <canvas className="rain-sky" />
                    <canvas className="rain-art" />
                </div>
                <button
                    ref={back}
                    hidden={!poster}
                    className="rain-back"
                    type="button"
                    aria-label="Show the landing page"
                    aria-keyshortcuts="Escape p"
                    onClick={() => illustration(false)}
                />
                <div className="rain-copy">
                    {front.present && (
                        <section
                            className="rain-cover"
                            ref={front.ref}
                            inert={reading}
                            aria-hidden={reading}
                        >
                            <button
                                ref={brand}
                                className="rain-brand"
                                type="button"
                                title="See the illustration (P)"
                                aria-keyshortcuts="p"
                                onClick={() => illustration(!poster)}
                            >
                                <BrandIdentity />
                            </button>
                            <h1>
                                {finished ? "That’s all" : "A feed you"}
                                <br />
                                {finished ? "for" : "can"}{" "}
                                <em>{finished ? "now." : "finish."}</em>
                            </h1>
                            {finished ? (
                                <p>
                                    You explored all {stories.length} features.
                                    The rest of the day is yours.
                                </p>
                            ) : (
                                <ul aria-label="What feedfold does">
                                    <li>
                                        One RSS reader for blogs, YouTube and
                                        websites.
                                    </li>{" "}
                                    <li>You choose what gets through.</li>
                                </ul>
                            )}
                            <div className="rain-actions">
                                {demoUrl && !finished && (
                                    <a href={demoUrl}>
                                        Try the demo
                                        <ArrowRight aria-hidden="true" />
                                    </a>
                                )}
                                {children}
                                {finished && (
                                    <button
                                        type="button"
                                        onClick={() => turn("next")}
                                    >
                                        Read again
                                    </button>
                                )}
                            </div>
                        </section>
                    )}
                    {inside.present && (
                        <div
                            ref={inside.ref}
                            inert={!reading}
                            aria-hidden={!reading}
                        >
                            <Newspaper
                                edition={reading ? edition : closing}
                                paused={paused || !reading}
                                ref={reading ? focusOnKeyboard : null}
                                turn={turn}
                            />
                        </div>
                    )}
                </div>
                <button
                    ref={reader}
                    className="rain-reader"
                    type="button"
                    aria-label={readerLabel}
                    aria-expanded={reading}
                    onClick={() => turn(reading ? "close" : "next")}
                >
                    <ReaderArt />
                </button>
                <button
                    type="button"
                    className="rain-cord"
                    aria-label={`Pull the cord for the ${night ? "morning" : "night"} edition`}
                    aria-pressed={night}
                    onClick={(e) => {
                        if (e.detail === 0) {
                            setNight((on) => !on);
                        }
                    }}
                />
                <div className="rain-foot">
                    <div className="rain-controls">
                        <button
                            type="button"
                            data-tooltip={`${musicLabel} (M)`}
                            aria-label={musicLabel}
                            aria-pressed={sound}
                            aria-keyshortcuts="m"
                            onClick={() => setSound(!sound)}
                        >
                            <AudioLines aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            data-tooltip={motionLabel}
                            aria-label={motionLabel}
                            onClick={toggleMotion}
                        >
                            <MotionIcon aria-hidden="true" />
                        </button>
                        <button
                            ref={clues}
                            className="rain-clues"
                            type="button"
                            data-tooltip="Printer’s notes (?)"
                            aria-label={`${notes ? "Hide" : "Show"} the printer’s notes`}
                            aria-pressed={notes}
                            aria-keyshortcuts="?"
                            onClick={() => setNotes(!notes)}
                        >
                            ?
                        </button>
                        {notes && (
                            <button
                                ref={pocket}
                                type="button"
                                data-tooltip="Fold a pocket edition (Z)"
                                aria-label="Fold a pocket edition"
                                aria-keyshortcuts="z"
                                onClick={showProof}
                            >
                                <BookOpen aria-hidden="true" />
                            </button>
                        )}
                    </div>
                    <LegalLinks />
                </div>
                <div className="rain-ribbon" aria-hidden="true" hidden />
                <div aria-hidden="true">
                    <canvas className="rain-grain" />
                </div>
                <p className="sr-only">
                    A reader shelters from a shower of ads and alerts. Open her
                    newspaper and use J and K to read. Pull the cord to change
                    the sky. Play the umbrella with keys 1 to 7. Press P for the
                    poster, B for a boat, Z for the pocket edition and Escape to
                    return.
                </p>
                <div className="sr-only" role="status">
                    {finished
                        ? "End of the edition. The rain has stopped."
                        : ""}
                </div>
            </div>
            <PocketEdition
                dialog={dialog}
                edition={edition}
                onOpenChange={setProofOpen}
            />
        </div>
    );
}
