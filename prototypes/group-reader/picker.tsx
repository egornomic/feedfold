import { useEffect, useLayoutEffect, useRef } from "react";
import "./picker.css";

const designs = ["Outline", "Inline", "Stream"];
const requested = Number(new URLSearchParams(location.search).get("v")) - 1;
export const initialDesign = designs[requested] ? requested : 0;

export function Picker({
    current,
    select,
}: {
    current: number;
    select: (index: number) => void;
}) {
    const picker = useRef<HTMLElement>(null);
    const highlight = useRef<HTMLSpanElement>(null);

    useLayoutEffect(() => {
        function position() {
            const item =
                picker.current?.querySelectorAll<HTMLElement>("button")[
                    current
                ];
            if (item && highlight.current) {
                highlight.current.style.width = `${item.offsetWidth}px`;
                highlight.current.style.transform = `translateX(${item.offsetLeft}px)`;
            }
        }
        position();
        window.addEventListener("resize", position);
        return () => window.removeEventListener("resize", position);
    }, [current]);

    useEffect(() => {
        const node = picker.current;
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() =>
                node?.setAttribute("data-ready", ""),
            );
        });
        return () => cancelAnimationFrame(frame);
    }, []);

    useEffect(() => {
        function key(event: KeyboardEvent) {
            const target = event.target;
            if (
                event.defaultPrevented ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey ||
                (target instanceof HTMLElement &&
                    (target.isContentEditable ||
                        target.closest("input, textarea, select"))) ||
                document.querySelector(
                    '[role="dialog"]:not(.sidebar), [role="menu"]',
                )
            ) {
                return;
            }
            const n = Number(event.key) - 1;
            const next =
                event.key === "ArrowRight"
                    ? (current + 1) % designs.length
                    : event.key === "ArrowLeft"
                      ? (current + designs.length - 1) % designs.length
                      : event.key.toLowerCase() === "r"
                        ? current
                        : n;
            if (designs[next]) {
                event.preventDefault();
                select(next);
            }
        }
        document.addEventListener("keydown", key);
        return () => document.removeEventListener("keydown", key);
    }, [current, select]);

    return (
        <nav
            className="proto-picker"
            ref={picker}
            aria-label="Prototype variants"
        >
            <span
                className="proto-picker-highlight"
                aria-hidden="true"
                ref={highlight}
            />
            {designs.map((design, i) => (
                <button
                    key={design}
                    type="button"
                    className="proto-picker-item"
                    data-active={current === i ? "" : undefined}
                    aria-current={current === i ? "true" : undefined}
                    onClick={() => select(i)}
                >
                    {design}
                </button>
            ))}
        </nav>
    );
}
