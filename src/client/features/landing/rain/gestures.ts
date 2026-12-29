import {
    cssTimeMilliseconds,
    interactionMotionIsInstant,
} from "../../../ui/motion";
import type { Birds } from "./birds";
import type { Umbrella } from "./canopy";
import { clamp, type Drawing, type Geometry, type Point } from "./drawing";
import { stories } from "./edition";
import type { Poster } from "./poster";
import type { Rain, Strip } from "./rain";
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

type Target =
    | { which: "sky"; strip: Strip | null }
    | { which: "dome"; panel: number }
    | { which: "bird" | "pool" | "sea" | "cord" | "dry" };

function waterAt({ g, poster }: Surface, { x, y }: Point) {
    if (y >= g.floor) {
        return "pool";
    }
    return poster.active && y >= poster.horizon && Math.abs(x - g.x) < g.R
        ? "sea"
        : null;
}

function hit(surface: Surface, p: Point): Target {
    const { g, c, umbrella, birds, rain } = surface;
    const { x, y } = p;
    if (Math.hypot(x - birds.x, y - birds.y + 7 * g.s) < 24) {
        return { which: "bird" };
    }
    const water = waterAt(surface, p);
    if (water) {
        return { which: water };
    }
    const top = umbrella.surface(x);
    if (Math.abs(x - g.x) >= g.R || y < top - 3) {
        return { which: "sky", strip: rain.find(x, y) };
    }
    return y <= top || umbrella.covers(c, x, y)
        ? { which: "dome", panel: umbrella.keyAt(c, x, y) }
        : { which: "dry" };
}

type Gesture = Target & {
    id: number;
    start: Point;
    last: Point;
    at: number;
    moved: boolean;
};

interface Interaction {
    still(): void;
    night(): void;
    uncover(): void;
    flock(): void;
    deliver(strip: Strip, y: number): void;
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
    let trail: (Point & { time: number }) | undefined;

    function local(e: PointerEvent) {
        const box = art.getBoundingClientRect();
        return { x: e.clientX - box.left, y: e.clientY - box.top };
    }
    function preview(strip: Strip | null, x = 0, y = 0) {
        const { g, rain, state } = current();
        const changed = rain.hover !== strip;
        rain.hover = strip;
        if (changed) {
            for (const animation of ribbon.getAnimations()) {
                animation.cancel();
            }
        }
        if (!strip) {
            ribbon.hidden = true;
        } else {
            const entering = ribbon.hidden;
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
            if (
                entering &&
                !drag &&
                !state.paused &&
                !interactionMotionIsInstant() &&
                !matchMedia("(prefers-reduced-motion: reduce)").matches
            ) {
                const start = left
                    ? "polygon(0 0, 0 0, 0 50%, 0 100%, 0 100%)"
                    : "polygon(100% 0, 100% 0, 100% 100%, 100% 100%, 100% 50%)";
                const styles = getComputedStyle(ribbon);
                ribbon.animate(
                    [{ clipPath: start }, { clipPath: styles.clipPath }],
                    {
                        duration: cssTimeMilliseconds(
                            styles,
                            "--duration-surface",
                        ),
                        easing: styles.getPropertyValue("--ease-out"),
                    },
                );
            }
        }
        if (changed) {
            actions.still();
        }
    }

    function wake(
        { g, poster, state, water, time }: Surface,
        { x, y }: Point,
        tap = false,
    ) {
        if (state.paused) {
            return;
        }
        if (trail && !tap) {
            const distance = Math.hypot(x - trail.x, y - trail.y);
            if (time - trail.time < 0.075 || distance < (drag ? 12 : 30)) {
                return;
            }
        }
        const depth =
            y < g.floor ? (y - poster.horizon) / (g.floor - poster.horizon) : 1;
        if (!depth) {
            return;
        }
        const strength = tap ? 1 : drag ? 0.8 : 0.58;
        water.touch(x, y, strength * depth ** 1.5);
        trail = { x, y, time };
    }

    function move(e: PointerEvent) {
        const surface = current();
        const { umbrella, rain, state, g } = surface;
        if (
            state.blocked ||
            (drag ? drag.id !== e.pointerId : e.pointerType === "touch")
        ) {
            return;
        }
        const p = local(e);
        const { x, y } = p;
        if (!drag) {
            const target = hit(surface, p);
            const { which } = target;
            if (e.timeStamp - lastHover < 65) {
                rain.gust(clamp(x - previousX, -19, 19) * 0.43);
            }
            previousX = x;
            lastHover = e.timeStamp;
            const panel = which === "dome" ? target.panel : -1;
            if (panel !== umbrella.hover && !state.paused) {
                umbrella.hover = panel;
                const key = umbrella.panels[panel];
                if (key) {
                    key.glint = Math.max(0.19, key.glint);
                }
            }
            if (which === "pool" || which === "sea") {
                wake(surface, p);
            }
            const strip = which === "sky" ? target.strip : null;
            art.style.cursor =
                which === "bird" || which === "dome" || strip
                    ? "pointer"
                    : which === "pool"
                      ? "crosshair"
                      : which === "sea"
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
        } else if (a.which === "dome") {
            const target = hit(surface, p);
            if (target.which === "dome" && target.panel !== a.panel) {
                a.panel = target.panel;
                actions.strike(a.panel, x);
            }
        } else if (a.which === "pool" || a.which === "sea") {
            if (waterAt(surface, p)) {
                wake(surface, p);
            }
        } else if (a.which === "sky") {
            if (a.strip !== rain.hover) {
                a.strip = null;
            }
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
        const { state, umbrella } = surface;
        if (e.button !== 0 || drag || state.blocked) {
            return;
        }
        const p = local(e);
        const { x, y } = p;
        const target: Target =
            e.currentTarget === cord ? { which: "cord" } : hit(surface, p);
        drag = {
            ...target,
            id: e.pointerId,
            start: p,
            last: p,
            at: e.timeStamp,
            moved: false,
        };
        (target.which === "cord" ? cord : art).setPointerCapture(e.pointerId);
        if (target.which === "cord") {
            umbrella.holding = true;
            umbrella.speed = 0;
        } else if (target.which === "dome") {
            actions.strike(target.panel, x);
        } else if (target.which === "sky") {
            preview(target.strip, x, y);
        } else if (target.which === "pool") {
            wake(surface, p, true);
        }
    }

    function up(e: PointerEvent) {
        if (!drag || drag.id !== e.pointerId) {
            return;
        }
        const { umbrella, state, rain } = current();
        const { x, y } = local(e);
        const { which, moved, start, at } = drag;
        const strip = which === "sky" ? drag.strip : null;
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
        } else if (tap && which === "sea") {
            actions.uncover();
        } else if (tap && which === "pool") {
            actions.sail(x, y);
        } else if (tap && which === "bird") {
            actions.flock();
        } else if (commit && strip && strip === rain.hover) {
            actions.deliver(strip, start.y);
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
