import { stories } from "../newspaper/stories";
import type { Birds } from "./birds";
import type { Umbrella } from "./canopy";
import { clamp, type Drawing, type Geometry, type Point } from "./drawing";
import type { Poster } from "./poster";
import type { Rain } from "./rain";
import type { Strip } from "./strip";
import type { Water } from "./water";

interface Surface {
    g: Geometry;
    c: Drawing;
    umbrella: Umbrella;
    birds: Birds;
    rain: Rain;
    water: Water;
    poster: Poster;
    state: { paused: boolean; blocked: boolean };
    time: number;
}

type Target =
    | { which: "sky"; strip: Strip | null }
    | { which: "dome"; panel: number }
    | { which: "bird" | "pool" | "sea" | "cord" | "dry" };

const ripples = {
    tap: { strength: 1, spacing: 0 },
    drag: { strength: 0.8, spacing: 12 },
    hover: { strength: 0.58, spacing: 30 },
};

const cursors = {
    bird: "pointer",
    dome: "pointer",
    pool: "crosshair",
    sea: "zoom-out",
    sky: "default",
    dry: "default",
    cord: "default",
};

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
        const { g, rain } = current();
        const changed = rain.hover !== strip;
        rain.hover = strip;
        if (!strip) {
            ribbon.hidden = true;
        } else {
            // A grabbed strip follows the pointer immediately, even mid-reveal.
            ribbon.classList.toggle("reveal", ribbon.hidden && !drag);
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
        }
        if (changed) {
            actions.still();
        }
    }

    function wake(
        { g, poster, state, water, time }: Surface,
        { x, y }: Point,
        kind: "hover" | "drag" | "tap",
    ) {
        if (state.paused) {
            return;
        }
        const { strength, spacing } = ripples[kind];
        if (trail && kind !== "tap") {
            const distance = Math.hypot(x - trail.x, y - trail.y);
            if (time - trail.time < 0.075 || distance < spacing) {
                return;
            }
        }
        const depth =
            y < g.floor ? (y - poster.horizon) / (g.floor - poster.horizon) : 1;
        if (!depth) {
            return;
        }
        water.touch(x, y, strength * depth ** 1.5);
        trail = { x, y, time };
    }

    function highlight(umbrella: Umbrella, panel: number) {
        if (panel === umbrella.hover) {
            return;
        }
        umbrella.hover = panel;
        const key = umbrella.panels[panel];
        if (key) {
            key.glint = Math.max(0.19, key.glint);
        }
    }

    function hover(surface: Surface, p: Point, timeStamp: number) {
        const { rain, umbrella, state } = surface;
        const { x, y } = p;
        const target = hit(surface, p);
        const { which } = target;
        if (timeStamp - lastHover < 65) {
            rain.gust(clamp(x - previousX, -19, 19) * 0.43);
        }
        previousX = x;
        lastHover = timeStamp;
        const panel = which === "dome" ? target.panel : -1;
        if (!state.paused) {
            highlight(umbrella, panel);
        }
        if (which === "pool" || which === "sea") {
            wake(surface, p, "hover");
        }
        const strip = which === "sky" ? target.strip : null;
        art.style.cursor = strip ? "pointer" : cursors[which];
        if (strip !== rain.hover) {
            preview(strip, x, y);
        }
    }

    function move(e: PointerEvent) {
        const surface = current();
        const { umbrella, rain, state, g } = surface;
        if (state.blocked) {
            return;
        }
        const a = drag;
        if (!a) {
            if (e.pointerType !== "touch") {
                hover(surface, local(e), e.timeStamp);
            }
            return;
        }
        if (a.id !== e.pointerId) {
            return;
        }
        const p = local(e);
        const { x, y } = p;
        const dy = y - a.start.y;
        a.moved ||= Math.hypot(x - a.start.x, dy) >= 14;
        switch (a.which) {
            case "cord": {
                const raw = clamp(dy, -7, 70 * g.s);
                umbrella.pull = raw + (dy - raw) * 0.13;
                umbrella.speed = clamp(
                    ((y - a.last.y) * 1000) / Math.max(1, e.timeStamp - a.at),
                    -530,
                    530,
                );
                actions.still();
                break;
            }
            case "dome": {
                const target = hit(surface, p);
                if (target.which === "dome" && target.panel !== a.panel) {
                    a.panel = target.panel;
                    actions.strike(a.panel, x);
                }
                break;
            }
            case "pool":
            case "sea":
                if (waterAt(surface, p)) {
                    wake(surface, p, "drag");
                }
                break;
            case "sky":
                if (a.strip && a.strip === rain.hover) {
                    preview(a.strip, x, y);
                } else {
                    a.strip = null;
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
            wake(surface, p, "tap");
        }
    }

    function release() {
        if (!drag) {
            return;
        }
        if (drag.which === "cord") {
            const { umbrella, state } = current();
            umbrella.holding = false;
            if (state.paused) {
                umbrella.pull = 0;
                actions.still();
            }
        }
        drag = null;
        preview(null);
    }

    function tap(which: Target["which"], x: number, y: number) {
        switch (which) {
            case "sea":
                actions.uncover();
                break;
            case "pool":
                actions.sail(x, y);
                break;
            case "bird":
                actions.flock();
                break;
        }
    }

    function up(e: PointerEvent) {
        if (!drag || drag.id !== e.pointerId) {
            return;
        }
        const surface = current();
        if (drag.which === "cord" && e.timeStamp - drag.at > 70) {
            surface.umbrella.speed = 0;
        }
        if (e.type === "pointerup" && !surface.state.blocked) {
            commit(drag, surface, local(e));
        }
        release();
    }

    function commit(
        gesture: Gesture,
        { umbrella, rain }: Surface,
        { x, y }: Point,
    ) {
        const { which, moved, start } = gesture;
        const distance = Math.hypot(x - start.x, y - start.y);
        switch (which) {
            case "cord":
                if (
                    distance < 8 ||
                    umbrella.pull > 32 ||
                    umbrella.speed > 370
                ) {
                    actions.night();
                }
                break;
            case "sky":
                if (gesture.strip && gesture.strip === rain.hover) {
                    actions.deliver(gesture.strip, start.y);
                }
                break;
            default:
                if (!moved && distance < 14) {
                    tap(which, x, y);
                }
        }
    }

    function clearHover() {
        if (!drag) {
            current().umbrella.hover = -1;
            preview(null);
        }
    }

    document.addEventListener("keydown", release, { signal });
    document.addEventListener("focusin", clearHover, { signal });
    for (const el of [cord, art] as HTMLElement[]) {
        el.addEventListener("pointermove", move, { signal });
        el.addEventListener("pointerdown", down, { signal });
        el.addEventListener("pointerup", up, { signal });
        el.addEventListener("pointercancel", up, { signal });
        el.addEventListener("lostpointercapture", up, { signal });
        el.addEventListener("pointerleave", clearHover, { signal });
    }
}
