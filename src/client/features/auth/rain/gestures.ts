import type { Birds } from "./birds";
import type { Umbrella } from "./canopy";
import { clamp, type Drawing, type Geometry, type Point } from "./drawing";
import { stories } from "./edition";
import type { Poster } from "./poster";
import type { Rain } from "./rain";
import type { SceneState } from "./scene";
import type { Water } from "./water";

interface Surface {
    g: Geometry;
    c: Drawing;
    umbrella: Umbrella;
    birds: Birds;
    rain: Rain;
    water: Water;
    poster: Poster;
    state: SceneState;
    time: number;
}

function hit({ g, c, umbrella, birds, poster }: Surface, x: number, y: number) {
    if (Math.hypot(x - birds.x, y - birds.y + 7 * g.s) < 24) {
        return "bird";
    }
    if (y >= g.floor) {
        return "pool";
    }
    const inside = Math.abs(x - g.x) < g.R;
    if (inside && poster.active && y >= poster.horizon) {
        return "sea";
    }
    const top = umbrella.surface(x);
    if (!inside || y < top - 3) {
        return "sky";
    }
    return y <= top || umbrella.covers(c, x, y) ? "dome" : "dry";
}

type Gesture = {
    id: number;
    which: ReturnType<typeof hit> | "cord";
    start: Point;
    last: Point;
    at: number;
    panel: number;
    strip: Rain["hover"];
    moved: boolean;
};

interface Interaction {
    still(): void;
    night(): void;
    uncover(): void;
    flock(): void;
    read(page: number): void;
    strike(index: number, x: number): void;
    sail(x: number, y: number): void;
}

export function listenToGestures(
    art: HTMLCanvasElement,
    cord: HTMLButtonElement,
    ribbon: HTMLElement,
    signal: AbortSignal,
    current: () => Surface,
    actions: Interaction,
) {
    let drag: Gesture | null = null;
    let previousX = 0,
        lastHover = 0;
    let trailX = -100,
        trailY = -100,
        trailAt = -1;

    function local(e: PointerEvent) {
        const box = art.getBoundingClientRect();
        return { x: e.clientX - box.left, y: e.clientY - box.top };
    }
    function preview(strip: Rain["hover"], x = 0, y = 0) {
        const { g, rain, state } = current();
        const changed = rain.hover !== strip;
        rain.hover = strip;
        if (!strip) {
            ribbon.hidden = true;
        } else {
            const left = x < g.x;
            ribbon.classList.toggle("from-right", !left);
            if (changed) {
                ribbon.hidden = false;
                ribbon.textContent = stories[strip.story]?.feature ?? "";
            }
            const width = ribbon.offsetWidth;
            const height = ribbon.offsetHeight;
            const angle = Math.PI / 90;
            // The free end tilts up on both sides of the page.
            const rise = width * Math.sin(angle);
            const pos = clamp(x - (left ? 6 : width - 6), 6, g.w - width - 6);
            const top = clamp(y - height / 2, 4 + rise, g.h - height - 4);
            ribbon.style.transform = `translate(${pos}px,${top}px) rotate(${left ? -angle : angle}rad)`;
            if (changed && !drag && !state.paused) {
                const start = left ? "inset(0 100% 0 0)" : "inset(0 0 0 100%)";
                ribbon.animate(
                    [{ clipPath: start }, { clipPath: "inset(0)" }],
                    { duration: 180, easing: "cubic-bezier(.23,1,.32,1)" },
                );
            }
        }
        if (changed) {
            actions.still();
        }
    }

    function wake(
        { g, poster, state, water, time }: Surface,
        x: number,
        y: number,
    ) {
        if (
            state.paused ||
            time - trailAt < 0.075 ||
            Math.hypot(x - trailX, y - trailY) < (drag ? 12 : 30)
        ) {
            return;
        }
        let strength = drag ? 0.8 : 0.58;
        if (y < g.floor) {
            if (
                !poster.active ||
                y <= poster.horizon ||
                Math.abs(x - g.x) >= g.R
            ) {
                return;
            }
            strength *=
                ((y - poster.horizon) / (g.floor - poster.horizon)) ** 1.5;
        }
        water.touch(x, y, strength);
        trailAt = time;
        trailX = x;
        trailY = y;
    }

    function move(e: PointerEvent) {
        const surface = current();
        const { c, umbrella, rain, state, g } = surface;
        if (state.blocked || (drag && drag.id !== e.pointerId)) {
            return;
        }
        const p = local(e);
        const { x, y } = p;
        const area = hit(surface, x, y);
        if (!drag) {
            if (e.pointerType === "touch") {
                return;
            }
            if (e.timeStamp - lastHover < 65) {
                rain.gust(clamp(x - previousX, -19, 19) * 0.43);
            }
            previousX = x;
            lastHover = e.timeStamp;
            const panel = area === "dome" ? umbrella.keyAt(c, x, y) : -1;
            if (panel !== umbrella.hover && !state.paused) {
                umbrella.hover = panel;
                const key = umbrella.panels[panel];
                if (key) {
                    key.glint = Math.max(0.19, key.glint);
                }
            }
            if (area === "pool" || area === "sea") {
                wake(surface, x, y);
            }
            const strip = area === "sky" ? rain.find(x, y) : null;
            art.style.cursor =
                area === "bird" || area === "dome" || strip
                    ? "pointer"
                    : area === "pool"
                      ? "crosshair"
                      : area === "sea"
                        ? "zoom-out"
                        : "default";
            if (strip !== rain.hover) {
                preview(strip, x, y);
            }
            return;
        }
        const a = drag;
        const dy = y - a.start.y;
        if (Math.hypot(x - a.start.x, dy) >= 14) {
            a.moved = true;
        }
        if (a.which === "cord") {
            const raw = clamp(dy, -7, 70 * g.s);
            umbrella.pull = raw + (dy - raw) * 0.13;
            umbrella.speed = clamp(
                ((y - a.last.y) * 1000) / Math.max(1, e.timeStamp - a.at),
                -530,
                530,
            );
            actions.still();
        } else if (a.which === "dome" && area === "dome") {
            const panel = umbrella.keyAt(c, x, y);
            if (panel !== a.panel) {
                actions.strike(panel, x);
            }
            a.panel = panel;
        } else if (a.which === "pool" || a.which === "sea") {
            wake(surface, x, y);
        } else if (a.which === "sky") {
            if (a.strip) {
                preview(a.strip, x, y);
            } else {
                rain.gust(x - a.last.x);
            }
        }
        a.last = p;
        a.at = e.timeStamp;
    }

    function down(e: PointerEvent) {
        const surface = current();
        const { c, state, umbrella, rain, water, time } = surface;
        if (e.button !== 0 || drag || state.blocked) {
            return;
        }
        const p = local(e);
        const { x, y } = p;
        const which = e.currentTarget === cord ? "cord" : hit(surface, x, y);
        const panel = which === "dome" ? umbrella.keyAt(c, x, y) : -1;
        const strip = which === "sky" ? rain.find(x, y) : null;
        drag = {
            id: e.pointerId,
            which,
            start: p,
            last: p,
            at: e.timeStamp,
            panel,
            strip,
            moved: false,
        };
        (which === "cord" ? cord : art).setPointerCapture(e.pointerId);
        if (which === "cord") {
            umbrella.holding = true;
            umbrella.speed = 0;
        }
        if (which === "dome") {
            actions.strike(panel, x);
        }
        if (which === "sky") {
            preview(strip, x, y);
        }
        if (which === "pool" && !state.paused) {
            trailAt = time;
            trailX = x;
            trailY = y;
            water.touch(x, y);
        }
    }

    function up(e: PointerEvent) {
        if (!drag || drag.id !== e.pointerId) {
            return;
        }
        const { umbrella, state, rain } = current();
        const { x, y } = local(e);
        const { which, moved, start, strip, at } = drag;
        const distance = Math.hypot(x - start.x, y - start.y);
        const commit = e.type === "pointerup" && !state.blocked;
        const tap = commit && !moved && distance < 14;
        drag = null;
        if (which === "cord") {
            umbrella.holding = false;
            if (e.timeStamp - at > 70) {
                umbrella.speed = 0;
            }
            if (
                commit &&
                (distance < 8 || umbrella.pull > 32 || umbrella.speed > 370)
            ) {
                actions.night();
            }
            if (state.paused) {
                umbrella.pull = 0;
                actions.still();
            }
        }
        if (tap && which === "sea") {
            actions.uncover();
        }
        if (tap && which === "pool") {
            actions.sail(x, y);
        }
        if (tap && which === "bird") {
            actions.flock();
        }
        if (commit && which === "sky" && strip && strip === rain.hover) {
            if (state.paused) {
                actions.read(strip.story);
            } else {
                rain.catchStrip(strip, x, y);
            }
        }
        preview(null);
    }
    for (const el of [cord, art] as HTMLElement[]) {
        el.addEventListener("pointermove", move, { signal });
        el.addEventListener("pointerdown", down, { signal });
        el.addEventListener("pointerup", up, { signal });
        el.addEventListener("pointercancel", up, { signal });
        el.addEventListener("lostpointercapture", up, { signal });
        el.addEventListener(
            "pointerleave",
            () => {
                if (drag) {
                    return;
                }
                current().umbrella.hover = -1;
                preview(null);
            },
            { signal },
        );
    }
}
