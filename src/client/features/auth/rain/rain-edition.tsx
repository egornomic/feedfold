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
    useEffect,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { appUrl } from "../../../api/api";
import { BrandIdentity } from "../../../ui/brand";
import { interactionMotionIsInstant } from "../../../ui/motion";
import { AuthLegalLinks } from "../auth";
import { cover, type Edition, openStory, stories, turnPage } from "./edition";
import { PocketEdition } from "./pocket";
import readerArt from "./reader.webp";
import "../homepage.css";
import { mountScene, type SceneState } from "./scene";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function demoLink(article?: number) {
    const path = article ? `articles/${article}` : "";
    if (import.meta.env.DEV) {
        return appUrl(`/${path}?data=demo`);
    }
    const demo = document.querySelector<HTMLMetaElement>(
        'meta[name="feedfold-demo"]',
    );
    return demo ? appUrl(demo.content + path) : undefined;
}

function changePoster(active: boolean) {
    if (window.location.pathname !== appUrl("/")) {
        return;
    }
    const url = new URL(location.href);
    url.hash = active ? "poster" : "";
    history.replaceState(history.state, "", url);
}

type PageAction = Parameters<typeof turnPage>[1];

function Newspaper({
    edition,
    turn,
}: {
    edition: Edition;
    turn: (action: PageAction) => void;
}) {
    const start = useRef<number | null>(null);
    const issue = useRef<HTMLElement>(null);
    const index = edition.page ?? 0;
    const story = stories[index];
    const last = edition.read.length === stories.length;
    const href = demoLink(story?.id);
    useLayoutEffect(() => {
        if (interactionMotionIsInstant()) {
            issue.current?.focus({ preventScroll: true });
        }
    }, []);
    if (!story) {
        return null;
    }
    return (
        <article
            aria-label="The Rain Edition"
            ref={issue}
            tabIndex={-1}
            className="rain-issue"
            onPointerDown={(e) => {
                start.current =
                    e.target instanceof Element && e.target.closest("button,a")
                        ? null
                        : e.clientX;
            }}
            onPointerUp={(e) => {
                if (
                    start.current !== null &&
                    Math.abs(start.current - e.clientX) > 45
                ) {
                    turn(start.current > e.clientX ? "next" : "previous");
                }
                start.current = null;
            }}
            onPointerCancel={() => {
                start.current = null;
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
                        key={item.id}
                        className={
                            edition.read.includes(i) ? "read" : undefined
                        }
                    />
                ))}
            </div>
            <div className="rain-sheet" aria-live="polite" aria-atomic="true">
                <div key={story.id}>
                    <small>{story.source}</small>
                    <h2>{story.title}</h2>
                    <p>{story.text}</p>
                </div>
            </div>
            <footer>
                {href ? (
                    <a href={href}>Read in demo ↗</a>
                ) : (
                    <span>{story.source}</span>
                )}
                <div className="rain-pages">
                    <button
                        type="button"
                        aria-label="Previous article"
                        aria-keyshortcuts="k ArrowLeft"
                        onClick={() => turn("previous")}
                    >
                        <ArrowLeft aria-hidden="true" />
                    </button>
                    {!last && (
                        <span>
                            {String(index + 1).padStart(2, "0")} /{" "}
                            {stories.length}
                        </span>
                    )}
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
    blocked,
    children,
}: {
    blocked: boolean;
    children: ReactNode;
}) {
    const root = useRef<HTMLElement>(null);
    const scene = useRef<ReturnType<typeof mountScene> | null>(null);
    const reader = useRef<HTMLButtonElement>(null);
    const back = useRef<HTMLButtonElement>(null);
    const brand = useRef<HTMLButtonElement>(null);
    const returnTo = useRef<HTMLElement | null>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const [proof, setProof] = useState(false);
    const [paused, setPaused] = useState(reducedMotion.matches);
    const [night, setNight] = useState(false);
    const [sound, setSound] = useState(false);
    const [notes, setNotes] = useState(false);
    const [poster, setPoster] = useState(
        () => location.hash === "#poster" && location.pathname === appUrl("/"),
    );
    const [edition, setEdition] = useState(cover);
    const { finished, page } = edition;
    const state: SceneState = {
        edition,
        night,
        sound,
        notes,
        paused,
        poster,
        blocked: blocked || proof,
    };
    const demo = demoLink();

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
        changePoster(active);
    }
    function read(index: number) {
        illustration(false);
        setEdition((current) => openStory(current, index));
    }
    function turn(action: PageAction) {
        if (poster) {
            illustration(false);
        }
        const next = turnPage(edition, action);
        if (next.finished !== finished) {
            setNight(false);
        }
        if (next.page === null && interactionMotionIsInstant()) {
            reader.current?.focus({ preventScroll: true });
        }
        setEdition(next);
    }
    function press() {
        dialog.current?.showModal();
        setProof(true);
    }

    const create = useEffectEvent((element: HTMLElement) =>
        mountScene(element, state, {
            read,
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
        return () => {
            instance.dispose();
            scene.current = null;
        };
    }, []);
    useLayoutEffect(() => {
        scene.current?.update(state);
    });
    useLayoutEffect(() => {
        if (!interactionMotionIsInstant()) {
            return;
        }
        const previous = returnTo.current;
        const target = poster
            ? back.current
            : previous?.isConnected
              ? previous
              : (root.current?.querySelector("article") ?? brand.current);
        target?.focus({ preventScroll: true });
    }, [poster]);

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
            setNotes(!notes);
        } else if (k === "z") {
            press();
        } else if (k === "b") {
            scene.current?.sail();
        } else if (k === "escape" && page !== null) {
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
            setPaused((on) => !on);
        }
    });
    useEffect(() => {
        const controller = new AbortController();
        const options = { signal: controller.signal };
        document.addEventListener("keydown", keydown, options);
        reducedMotion.addEventListener(
            "change",
            () => setPaused(reducedMotion.matches),
            options,
        );
        window.addEventListener(
            "hashchange",
            () =>
                setPoster(
                    location.hash === "#poster" &&
                        location.pathname === appUrl("/"),
                ),
            options,
        );
        return () => controller.abort();
    }, []);

    const musicLabel = sound ? "Mute sound" : "Listen to the rain";
    const motionLabel = paused ? "Resume motion" : "Pause motion";
    const readerLabel = finished
        ? "Read this edition again"
        : page !== null
          ? "Close the blue newspaper"
          : "Open the reader’s blue newspaper";
    return (
        <div className="homepage">
            <main
                className="rain-scene"
                ref={root}
                data-night={night}
                data-poster={poster}
                data-paused={paused}
            >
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
                <div className="rain-copy" inert={poster}>
                    {page === null ? (
                        <section className="rain-cover">
                            <button
                                ref={brand}
                                className="rain-brand"
                                type="button"
                                title="See the illustration (P)"
                                aria-keyshortcuts="p"
                                onClick={() => illustration(true)}
                            >
                                <BrandIdentity />
                            </button>
                            <h1>
                                {finished ? (
                                    <>
                                        That’s all
                                        <br />
                                        for <em>now.</em>
                                    </>
                                ) : (
                                    <>
                                        A feed you
                                        <br />
                                        can <em>finish.</em>
                                    </>
                                )}
                            </h1>
                            {finished ? (
                                <p>
                                    You read all {stories.length} stories. The
                                    rest of the day is yours.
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
                                {demo && !finished && (
                                    <a className="rain-demo" href={demo}>
                                        Try the demo
                                        <ArrowRight aria-hidden="true" />
                                    </a>
                                )}
                                {children}
                                {finished && (
                                    <button
                                        className="rain-restart"
                                        type="button"
                                        onClick={() => turn("next")}
                                    >
                                        Read again
                                    </button>
                                )}
                            </div>
                        </section>
                    ) : (
                        <Newspaper edition={edition} turn={turn} />
                    )}
                </div>
                <button
                    ref={reader}
                    className="rain-reader"
                    type="button"
                    aria-label={readerLabel}
                    aria-expanded={page !== null}
                    onClick={() => turn(page === null ? "next" : "close")}
                >
                    <img
                        alt=""
                        src={readerArt}
                        width="1024"
                        height="1536"
                        draggable={false}
                        fetchPriority="high"
                    />
                </button>
                <button
                    type="button"
                    className="rain-cord"
                    aria-label={
                        night
                            ? "Pull the cord for the morning edition"
                            : "Pull the cord for the night edition"
                    }
                    aria-pressed={night}
                    onClick={(e) => {
                        if (e.detail === 0) {
                            setNight((on) => !on);
                        }
                    }}
                />
                <div className="rain-foot" inert={poster}>
                    <div className="rain-controls">
                        <button
                            type="button"
                            title={musicLabel}
                            aria-label={musicLabel}
                            aria-pressed={sound}
                            aria-keyshortcuts="m"
                            onClick={() => setSound(!sound)}
                        >
                            <AudioLines aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            title={motionLabel}
                            aria-label={motionLabel}
                            onClick={() => setPaused(!paused)}
                        >
                            {paused ? (
                                <Play aria-hidden="true" />
                            ) : (
                                <Pause aria-hidden="true" />
                            )}
                        </button>
                        <button
                            className="rain-clues"
                            type="button"
                            title="Printer’s notes (?)"
                            aria-label={
                                notes
                                    ? "Hide the printer’s notes"
                                    : "Show the printer’s notes"
                            }
                            aria-pressed={notes}
                            aria-keyshortcuts="?"
                            onClick={() => setNotes(!notes)}
                        >
                            ?
                        </button>
                        {notes && (
                            <button
                                type="button"
                                title="Fold a pocket edition (Z)"
                                aria-label="Fold a pocket edition"
                                aria-keyshortcuts="z"
                                onClick={press}
                            >
                                <BookOpen aria-hidden="true" />
                            </button>
                        )}
                    </div>
                    <AuthLegalLinks />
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
            </main>
            <PocketEdition
                dialog={dialog}
                edition={edition}
                onClose={() => setProof(false)}
            />
        </div>
    );
}
