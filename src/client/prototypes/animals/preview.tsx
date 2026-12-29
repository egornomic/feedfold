import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { assert } from "../../../shared/assert";
import "../../fonts/plex.css";
import "../../styles/base.css";
import "../../features/landing/entry.css";
import {
    EntryMotion,
    useEntryMotionState,
} from "../../features/landing/entry-motion";
import {
    type Geometry,
    observeLayout,
} from "../../features/landing/rain/drawing";
import RainEdition from "../../features/landing/rain/rain-edition";
import { placeReader, Reader, readers } from "./reader-art";
import "./picker.css";
import "./readers.css";

const requested = Number(new URLSearchParams(location.search).get("v")) - 1;
const root = document.getElementById("root");
assert(root, "Missing prototype root");

function Preview() {
    const [index, setIndex] = useState(readers[requested] ? requested : 0);
    const [replay, setReplay] = useState(0);
    const picker = useRef<HTMLElement>(null);
    const highlight = useRef<HTMLSpanElement>(null);
    const reader = readers[index] ?? readers[0];
    const motion = useEntryMotionState();
    const [page, setPage] = useState<Geometry>();
    const observe = useCallback(
        (element: HTMLDivElement) => observeLayout(element, setPage),
        [],
    );
    const frame = useMemo(
        () => page && placeReader(page, reader),
        [page, reader],
    );

    useLayoutEffect(() => {
        const nav = picker.current;
        const pill = highlight.current;
        const active = nav?.querySelector<HTMLButtonElement>("[data-active]");
        if (!nav || !pill || !active) {
            return;
        }
        const url = new URL(location.href);
        url.searchParams.set("v", String(index + 1));
        history.replaceState(null, "", url);
        const move = () => {
            pill.style.width = `${active.offsetWidth}px`;
            pill.style.transform = `translateX(${active.offsetLeft}px)`;
        };
        move();
        requestAnimationFrame(() =>
            requestAnimationFrame(() => nav.setAttribute("data-ready", "")),
        );
        window.addEventListener("resize", move);
        return () => window.removeEventListener("resize", move);
    }, [index]);

    useLayoutEffect(() => {
        function pick(event: KeyboardEvent) {
            const { target, key } = event;
            if (
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey ||
                (target instanceof HTMLElement &&
                    (target.isContentEditable ||
                        target.matches("input,textarea,select")))
            ) {
                return;
            }
            const count = readers.length;
            const number = Number(key);
            if (number >= 1 && number <= count) {
                setIndex(number - 1);
            } else if (key === "ArrowRight" || key === "ArrowLeft") {
                const step = key === "ArrowRight" ? 1 : -1;
                setIndex((i) => (i + step + count) % count);
            } else if (key.toLowerCase() === "r") {
                setReplay((n) => n + 1);
            } else {
                return;
            }
            // Reserve picker shortcuts before the newspaper handles the same keys.
            event.preventDefault();
        }
        document.addEventListener("keydown", pick, true);
        return () => document.removeEventListener("keydown", pick, true);
    }, []);

    return (
        <>
            <main className="entry" data-paused={motion.paused}>
                <div className="entry-page" ref={observe}>
                    {frame && (
                        <div style={frame.style}>
                            <EntryMotion value={motion}>
                                <Reader value={reader}>
                                    <RainEdition
                                        key={replay}
                                        layout={frame.layout}
                                        blocked={false}
                                    >
                                        <a href="/login">Sign in</a>
                                    </RainEdition>
                                </Reader>
                            </EntryMotion>
                        </div>
                    )}
                </div>
            </main>
            <nav
                className="proto-picker"
                ref={picker}
                data-position={
                    page && window.innerHeight - page.floor < 64
                        ? "top"
                        : undefined
                }
                aria-label="Prototype variants"
            >
                <span
                    className="proto-picker-highlight"
                    ref={highlight}
                    aria-hidden="true"
                />
                {readers.map(({ name }, i) => (
                    <button
                        key={name}
                        type="button"
                        className="proto-picker-item"
                        aria-keyshortcuts={String(i + 1)}
                        data-active={index === i ? "" : undefined}
                        aria-current={index === i ? "true" : undefined}
                        onClick={() => setIndex(i)}
                    >
                        {name}
                    </button>
                ))}
            </nav>
        </>
    );
}

createRoot(root).render(<Preview />);
