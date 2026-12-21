import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import "./picker.css";

const variants = ["Stack", "Index", "Grid"];

function requested() {
    const value = Number(new URLSearchParams(location.search).get("v"));
    return Number.isInteger(value) && value >= 1 && value <= variants.length
        ? value - 1
        : 0;
}

export function useVariant() {
    const [current, setCurrent] = useState(requested);
    const [revision, setRevision] = useState(0);
    const nav = useRef<HTMLElement>(null);
    const highlight = useRef<HTMLSpanElement>(null);

    const choose = useCallback((index: number) => {
        setCurrent(index);
        setRevision((n) => n + 1);
    }, []);

    useLayoutEffect(() => {
        const url = new URL(location.href);
        url.searchParams.set("v", String(current + 1));
        history.replaceState(history.state, "", url);
        function move() {
            const item =
                nav.current?.querySelector<HTMLButtonElement>("[data-active]");
            if (item && highlight.current) {
                highlight.current.style.width = `${item.offsetWidth}px`;
                highlight.current.style.transform = `translateX(${item.offsetLeft}px)`;
            }
        }
        move();
        window.addEventListener("resize", move);
        return () => window.removeEventListener("resize", move);
    }, [current]);

    useEffect(() => {
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() =>
                nav.current?.setAttribute("data-ready", ""),
            );
        });
        return () => cancelAnimationFrame(frame);
    }, []);

    useEffect(() => {
        function key(event: KeyboardEvent) {
            const target = event.target;
            if (
                !(target instanceof HTMLElement) ||
                target.closest(
                    "input,textarea,select,[role=menu],[role=dialog]",
                ) ||
                target.isContentEditable ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey
            ) {
                return;
            }
            const n = Number(event.key);
            if (n >= 1 && n <= variants.length) {
                choose(n - 1);
            } else if (event.key === "ArrowRight") {
                choose((current + 1) % variants.length);
            } else if (event.key === "ArrowLeft") {
                choose((current + variants.length - 1) % variants.length);
            } else if (event.key.toLowerCase() === "r") {
                choose(current);
            } else {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
        }
        document.addEventListener("keydown", key);
        return () => document.removeEventListener("keydown", key);
    }, [current, choose]);

    const picker = createPortal(
        <nav className="proto-picker" aria-label="Prototype variants" ref={nav}>
            <span
                className="proto-picker-highlight"
                aria-hidden="true"
                ref={highlight}
            />
            {variants.map((name, index) => (
                <button
                    key={name}
                    type="button"
                    className="proto-picker-item"
                    data-active={index === current ? "" : undefined}
                    aria-current={index === current ? "true" : undefined}
                    onClick={() => choose(index)}
                >
                    {name}
                </button>
            ))}
        </nav>,
        document.body,
    );
    return { picker, revision, variant: variants[current]?.toLowerCase() };
}
