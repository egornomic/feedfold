import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { assert } from "../../src/shared/assert";

// Keep the app's touch target and button styles out of the comparison controls.
const host = document.getElementById("picker");
assert(host, "Missing picker mount");
const pickerRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
const styles = `.proto-picker {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 999px;
  background: rgba(10, 10, 10, 0.82);
  -webkit-backdrop-filter: blur(12px) saturate(1.4);
  backdrop-filter: blur(12px) saturate(1.4);
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.08) inset,
    0 8px 24px rgba(0, 0, 0, 0.24),
    0 2px 6px rgba(0, 0, 0, 0.12);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1;
  -webkit-font-smoothing: antialiased;
  user-select: none;
  -webkit-user-select: none;
}

.proto-picker-highlight {
  position: absolute;
  top: 4px;
  left: 0;
  height: 28px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
}

/* The slide is enabled only after first paint (data-ready), so load doesn't animate. */
.proto-picker[data-ready] .proto-picker-highlight {
  transition:
    transform 250ms cubic-bezier(0.23, 1, 0.32, 1),
    width 250ms cubic-bezier(0.23, 1, 0.32, 1);
}

@media (prefers-reduced-motion: reduce) {
  .proto-picker[data-ready] .proto-picker-highlight { transition: none; }
}

.proto-picker-item {
  position: relative; /* sits above the highlight */
  display: flex;
  align-items: center;
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.55);
  font: inherit;
  cursor: pointer;
  transition:
    color 150ms ease-out,
    transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
}

@media (hover: hover) and (pointer: fine) {
  .proto-picker-item:hover {
    color: rgba(255, 255, 255, 0.85);
  }
}

.proto-picker-item:active {
  transform: scale(0.97);
}

.proto-picker-item:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.4);
  outline-offset: 2px;
}

.proto-picker-item[data-active] {
  color: #fff;
}

.proto-picker-divider {
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: rgba(255, 255, 255, 0.12);
}

.proto-picker-replay {
  padding: 0 10px;
  font-size: 14px;
}

.proto-picker[data-position="top"] {
  bottom: auto;
  top: 24px;
}`;

export function Picker({
    names,
    current,
    select,
    replay,
}: {
    names: string[];
    current: number;
    select: (index: number) => void;
    replay: () => void;
}) {
    const nav = useRef<HTMLElement>(null);
    const highlight = useRef<HTMLSpanElement>(null);

    useLayoutEffect(() => {
        const picker = nav.current;
        const slide = highlight.current;
        const item = picker?.querySelectorAll("button")[current];
        assert(picker && slide && item, "Missing picker controls");
        const move = () => {
            slide.style.width = `${item.offsetWidth}px`;
            slide.style.transform = `translateX(${item.offsetLeft}px)`;
        };
        move();
        window.addEventListener("resize", move);
        requestAnimationFrame(() =>
            requestAnimationFrame(() => {
                picker.setAttribute("data-ready", "");
            }),
        );
        return () => window.removeEventListener("resize", move);
    }, [current]);

    useLayoutEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            if (
                /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) ||
                target.isContentEditable ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey
            ) {
                return;
            }
            const n = Number(event.key);
            if (n >= 1 && n <= names.length) {
                select(n - 1);
            } else if (event.key === "ArrowRight") {
                select((current + 1) % names.length);
            } else if (event.key === "ArrowLeft") {
                select((current + names.length - 1) % names.length);
            } else if (event.key.toLowerCase() === "r") {
                replay();
            }
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [names, current, select, replay]);

    return createPortal(
        <>
            <style>{styles}</style>
            <nav
                ref={nav}
                className="proto-picker"
                aria-label="Prototype variants"
            >
                <span
                    className="proto-picker-highlight"
                    ref={highlight}
                    aria-hidden="true"
                />
                {names.map((name, i) => (
                    <button
                        key={name}
                        type="button"
                        className="proto-picker-item"
                        data-active={i === current ? "" : undefined}
                        aria-current={i === current ? "true" : undefined}
                        onClick={() => select(i)}
                    >
                        {name}
                    </button>
                ))}
                <span className="proto-picker-divider" aria-hidden="true" />
                <button
                    type="button"
                    className="proto-picker-item proto-picker-replay"
                    aria-label="Replay animation (R)"
                    onClick={replay}
                >
                    ↻
                </button>
            </nav>
        </>,
        pickerRoot,
    );
}
