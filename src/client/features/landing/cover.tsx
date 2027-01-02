import { AudioLines, BookOpen } from "lucide-react";
import {
    type ReactNode,
    useEffectEvent,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { appUrl } from "../../platform/app-url";
import { BrandIdentity } from "../../ui/brand";
import {
    focusOnKeyboard,
    MotionControl,
    useEntryMotion,
} from "../../ui/entry-motion";
import { LegalLinks } from "../../ui/legal-links";
import { useMotionPresence } from "../../ui/motion";
import { CoverIntro } from "./cover-intro";
import { Newspaper } from "./newspaper/newspaper";
import {
    initialProgress,
    openStory,
    type PageAction,
    turnPage,
} from "./newspaper/reading";
import { PocketGuide } from "./pocket-guide/pocket-guide";
import { ReaderArt } from "./reader-art";
import type { Geometry } from "./scene/drawing";
import "./homepage.css";
import { mountScene, type SceneState } from "./scene/scene";

const isPoster = () =>
    location.hash === "#poster" && location.pathname === appUrl("/");

export default function Cover({
    layout,
    blocked,
    pending,
    children,
}: {
    layout: Geometry;
    blocked: boolean;
    pending: boolean;
    children: ReactNode;
}) {
    const root = useRef<HTMLDivElement>(null);
    const scene = useRef<ReturnType<typeof mountScene> | null>(null);
    const reader = useRef<HTMLButtonElement>(null);
    const back = useRef<HTMLButtonElement>(null);
    const brand = useRef<HTMLButtonElement>(null);
    const notesButton = useRef<HTMLButtonElement>(null);
    const guideButton = useRef<HTMLButtonElement>(null);
    const returnTo = useRef<HTMLElement | null>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const [guideOpen, setGuideOpen] = useState(false);
    const { paused, toggleMotion } = useEntryMotion();
    const [night, setNight] = useState(false);
    const [sound, setSound] = useState(false);
    const [notes, setNotes] = useState(false);
    const [poster, setPoster] = useState(isPoster);
    const [progress, setProgress] = useState(initialProgress);
    const { finished, reading } = progress;
    const front = useMotionPresence(!reading);
    const inside = useMotionPresence(reading);
    const state: SceneState = {
        layout,
        progress,
        night,
        sound,
        notes: notes && !blocked,
        paused: paused || guideOpen,
        poster: poster && !blocked,
        blocked: blocked || pending || guideOpen,
    };

    function setPosterMode(active: boolean) {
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
            setPosterMode(false);
        }
        const next = turnPage(progress, action);
        if (next.finished !== finished) {
            setNight(false);
        }
        if (!next.reading) {
            focusOnKeyboard(reader.current);
        }
        setProgress(next);
    }
    function openGuide() {
        dialog.current?.showModal();
    }

    function toggleSound() {
        setSound((on) => !on);
    }
    function toggleNotes() {
        if (poster) {
            setPosterMode(false);
        }
        if (document.activeElement === guideButton.current) {
            notesButton.current?.focus({ preventScroll: true });
        }
        setNotes(!notes);
    }
    function dismiss() {
        if (scene.current?.cancelFlight()) {
            return;
        }
        if (poster) {
            setPosterMode(false);
        } else if (notes) {
            toggleNotes();
        } else if (reading) {
            turn("close");
        }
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
        if (k.length === 1) {
            letters.current = (letters.current + k).slice(-4);
        }
        if (letters.current === "fold") {
            letters.current = "";
            scene.current?.flock();
            return;
        }
        switch (k) {
            case "escape":
                return dismiss();
            case "p":
                return setPosterMode(!poster);
            case "m":
                return toggleSound();
            case "?":
                return toggleNotes();
            case "z":
                return openGuide();
            case "b":
                return scene.current?.sail();
            case "j":
            case "arrowright":
                e.preventDefault();
                return turn("next");
            case "k":
            case "arrowleft":
                e.preventDefault();
                return turn("previous");
            case " ":
                if (
                    e.target instanceof Element &&
                    e.target.closest("button,a")
                ) {
                    return;
                }
                e.preventDefault();
                return toggleMotion();
            default:
                if (/^[1-7]$/.test(k)) {
                    scene.current?.strike(Number(k) - 1);
                }
        }
    });

    const create = useEffectEvent((element: HTMLElement) =>
        mountScene(element, state, {
            mute: () => setSound(false),
            read: (index) =>
                setProgress((current) => openStory(current, index)),
            night: () => setNight((on) => !on),
            uncover: () => setPosterMode(false),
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
        // A modal dialog stays interactive even when its parent becomes inert.
        if (blocked && guideOpen) {
            dialog.current?.close();
        }
    });
    useLayoutEffect(() => {
        // Tab can uncover a control while the poster is still rolling down.
        // Keep focus on the control the reader just reached.
        if (
            !poster &&
            document.activeElement?.closest(".landing-content, .landing-footer")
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

    const soundLabel = sound ? "Mute sound" : "Listen to the rain";
    const readerLabel = finished
        ? "Read again from the start"
        : reading
          ? "Close the blue newspaper"
          : "Open the reader’s blue newspaper";
    return (
        <div className="homepage" inert={blocked} aria-hidden={blocked}>
            <div className="landing-scene" ref={root} data-night={night}>
                <div aria-hidden="true">
                    <canvas className="scene-sky" />
                    <canvas className="scene-art" />
                </div>
                <button
                    ref={back}
                    hidden={!poster}
                    className="poster-back"
                    type="button"
                    aria-label="Show the landing page"
                    aria-keyshortcuts="Escape p"
                    onClick={() => setPosterMode(false)}
                />
                <div className="landing-content">
                    {front.present && (
                        <section
                            className="cover-intro"
                            ref={front.ref}
                            inert={reading}
                            aria-hidden={reading}
                        >
                            <button
                                ref={brand}
                                className="cover-brand"
                                type="button"
                                title="See the illustration (P)"
                                aria-keyshortcuts="p"
                                onClick={() => setPosterMode(!poster)}
                            >
                                <BrandIdentity />
                            </button>
                            <CoverIntro
                                finished={finished}
                                onRestart={() => turn("next")}
                            >
                                {children}
                            </CoverIntro>
                        </section>
                    )}
                    {inside.present && (
                        <div
                            ref={inside.ref}
                            inert={!reading}
                            aria-hidden={!reading}
                        >
                            <Newspaper
                                progress={progress}
                                paused={paused}
                                turn={turn}
                            />
                        </div>
                    )}
                </div>
                <button
                    ref={reader}
                    className="scene-reader"
                    type="button"
                    aria-label={readerLabel}
                    aria-expanded={reading}
                    onClick={() => turn(reading ? "close" : "next")}
                >
                    <ReaderArt />
                </button>
                <button
                    type="button"
                    className="scene-cord"
                    aria-label={`Switch to ${night ? "day" : "night"} mode`}
                    aria-pressed={night}
                    onClick={(e) => {
                        if (e.detail === 0) {
                            setNight((on) => !on);
                        }
                    }}
                />
                <div className="landing-footer">
                    <div className="scene-controls">
                        <button
                            type="button"
                            data-tooltip={`${soundLabel} (M)`}
                            aria-label={soundLabel}
                            aria-pressed={sound}
                            aria-keyshortcuts="m"
                            onClick={toggleSound}
                        >
                            <AudioLines aria-hidden="true" />
                        </button>
                        <MotionControl />
                        <button
                            ref={notesButton}
                            className="scene-notes"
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
                                ref={guideButton}
                                type="button"
                                disabled={pending}
                                data-tooltip="Make a pocket guide (Z)"
                                aria-label="Make a pocket guide"
                                aria-keyshortcuts="z"
                                onClick={openGuide}
                            >
                                <BookOpen aria-hidden="true" />
                            </button>
                        )}
                    </div>
                    <LegalLinks />
                </div>
                <div className="story-preview" aria-hidden="true" hidden />
                <canvas className="scene-grain" inert />
                <p className="sr-only">
                    A reader shelters from a shower of ads and alerts. Press J
                    to open the newspaper or turn to the next page. Press K to
                    go back and Escape to close the paper. Pull the cord to
                    switch between day and night. Play the umbrella with keys 1
                    to 7. Press P for the poster, B for a boat or Z for the
                    printable pocket guide.
                </p>
                <div className="sr-only" role="status">
                    {finished ? "Thanks for reading." : ""}
                </div>
            </div>
            <PocketGuide
                dialog={dialog}
                progress={progress}
                onOpenChange={setGuideOpen}
            />
        </div>
    );
}
