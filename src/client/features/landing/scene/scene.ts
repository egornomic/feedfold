import { assert } from "../../../../shared/assert";
import { interactionMotionIsInstant } from "../../../ui/motion";
import type { ReadingProgress } from "../newspaper/reading";
import { type FlockReason, SceneAudio } from "./audio";
import { Birds } from "./birds";
import { Umbrella } from "./canopy";
import { launchPlane } from "./delivery";
import {
    context,
    type Drawing,
    easeInOut,
    type Geometry,
    layer,
    type Point,
    physicsHz,
    tau,
} from "./drawing";
import { listenToGestures } from "./gestures";
import { Letters } from "./letters";
import { annotations } from "./notes";
import { Poster, PosterImage } from "./poster";
import { Rain } from "./rain";
import { grain } from "./sky";
import type { Strip } from "./strip";
import { Water } from "./water";

export interface SceneState {
    layout: Geometry;
    progress: ReadingProgress;
    night: boolean;
    poster: boolean;
    notes: boolean;
    sound: boolean;
    paused: boolean;
    blocked: boolean;
}

interface Actions {
    night(): void;
    mute(): void;
    uncover(): void;
    read(index: number): void;
}

const frameInterval = 1000 / 60;

// The scene owns one clock. React supplies reading and control state, never
// frame positions. Everything below belongs to this one mounted homepage.
export function mountScene(
    root: HTMLElement,
    initial: SceneState,
    actions: Actions,
) {
    function element<T extends HTMLElement>(selector: string) {
        const node = root.querySelector<T>(selector);
        assert(node, `Missing ${selector} in the landing scene.`);
        return node;
    }
    const art = element<HTMLCanvasElement>(".scene-art");
    const sky = element<HTMLCanvasElement>(".scene-sky");
    const stock = element<HTMLCanvasElement>(".scene-grain");
    const reader = element<HTMLImageElement>(".scene-reader img");
    const copy = element(".landing-content");
    const cord = element<HTMLButtonElement>(".scene-cord");
    const ribbon = element(".story-preview");
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    const sea = new PosterImage(() => {
        poster.prepare();
        still();
    }, actions.uncover);
    const audio = new SceneAudio(actions.mute);
    const printing = matchMedia("print");
    const fields = Object.keys(initial) as (keyof SceneState)[];
    let state = initial;
    let g: Geometry,
        c: Drawing,
        umbrella: Umbrella,
        rain: Rain,
        letters: Letters,
        water: Water,
        birds: Birds,
        poster: Poster;
    let frame = 0,
        last = 0,
        next = 0,
        time = 0,
        notesTarget = 0,
        notesAlpha = 0;
    const played = new Set<number>();
    let change: ReturnType<typeof reveal> | null = null;
    let delivery: ReturnType<typeof launchPlane> | null = null;

    function stopDelivery() {
        delivery?.dispose();
        delivery = null;
    }

    function finishDelivery() {
        const page = delivery?.pendingPage;
        if (page !== undefined) {
            actions.read(page);
        }
        stopDelivery();
    }

    function finishUncover() {
        if (!poster.active && poster.position > 0) {
            poster.set(false, true);
            draw();
        }
    }

    function deliver(strip: Strip, y: number) {
        if (state.poster) {
            actions.uncover();
        }
        if (state.paused) {
            actions.read(strip.story);
            return;
        }
        delivery = launchPlane(
            root,
            copy,
            g,
            rain.lift(strip),
            y,
            delivery?.handOff(),
        );
    }

    function resize() {
        g = state.layout;
        const { w, h } = g;
        c = context(art, w, h, g.dpr);
        grain(stock, g);
        poster = new Poster(g, context(sky, w, h, g.dpr), sea, root);
        poster.background(state.night, state.progress.finished);
        if (state.poster) {
            poster.set(true, true);
        }
        umbrella = new Umbrella(g);
        water = new Water(g, poster, reader);
        letters = new Letters(g, water);
        rain = new Rain(g, poster, letters, state.progress);
        birds = new Birds(g);
        change = null;
        ribbon.hidden = true;
    }

    function draw(dt = 0) {
        const { night, paused, progress } = state;
        c.clearRect(0, 0, g.w, g.h);
        rain.opacity = birds.rainOpacity;
        audio.fadeRain(rain.opacity);
        umbrella.tick(dt);
        // The cloth and the type exchange momentum on the same clock.
        const elapsed = dt * (night ? 0.67 : 1);
        const steps = Math.ceil(elapsed * physicsHz);
        for (let i = 0; i < steps; i++) {
            const step = elapsed / steps;
            umbrella.flex(step);
            if (!progress.finished) {
                letters.move(step, umbrella, rain.opacity);
                rain.tick(step, time, umbrella);
            }
        }
        if (rain.opacity === 0 && rain.hover) {
            rain.hover = null;
            ribbon.hidden = true;
            art.style.cursor = "default";
        }
        if (!progress.finished) {
            rain.paint(c);
        }
        poster.draw(c, dt, time, paused);
        water.surface(c, dt, time);
        poster.fold(c);
        umbrella.paint(c, time, night);
        if (!progress.finished) {
            letters.paint(c, night, rain.opacity);
        }
        water.paint(c, dt, time);
        birds.draw(c, dt, time, night);
        if (delivery?.draw(dt, actions.read)) {
            stopDelivery();
        }
        if (change?.(c, dt)) {
            change = null;
        }
        notesAlpha =
            notesTarget + (notesAlpha - notesTarget) * Math.exp(-dt * 20);
        if (notesAlpha > 0.01) {
            annotations(c, g, umbrella.cordTip, notesAlpha, progress);
        }
    }

    function tick(now: number) {
        frame = requestAnimationFrame(tick);
        if (now < next - 0.6) {
            return;
        }
        next = Math.max(next, now - 2) + frameInterval;
        const dt = last ? Math.min((now - last) / 1000, 0.034) : 0;
        last = now;
        time += dt;
        draw(dt);
    }
    function playback() {
        const visible = !document.hidden && !printing.matches;
        audio.update(
            state.sound && visible && !state.blocked,
            state.night,
            state.paused ? 0 : state.progress.unreadFraction,
        );
        if (state.paused || !visible) {
            cancelAnimationFrame(frame);
            frame = 0;
        } else if (!frame) {
            last = next = 0;
            frame = requestAnimationFrame(tick);
        }
    }
    function still() {
        if (state.paused) {
            draw();
        }
    }
    function flock(reason: FlockReason = "discovery") {
        played.clear();
        if (!state.paused) {
            const launched = birds.release(rain.flock);
            if (!launched && reason === "discovery") {
                return;
            }
        }
        audio.flock(reason);
    }
    function strike(index: number, at?: number) {
        const panel = umbrella.panels[index];
        if (!panel) {
            return;
        }
        if (!state.paused) {
            const x = at ?? panel.m;
            umbrella.note(panel);
            letters.note(x, umbrella.surface(x));
        }
        audio.note(index);
        played.add(index);
        if (played.size === umbrella.panels.length) {
            flock();
        }
    }
    function sail(x = g.w * 0.35, y = g.floor + (g.h - g.floor) * 0.45) {
        water.launch(x, y, state.paused);
        still();
    }

    function updateDelivery(prev: SceneState) {
        if (!delivery) {
            return;
        }
        if (state.paused && !prev.paused) {
            // The pocket guide includes the story we just caught.
            return finishDelivery();
        }
        if (state.blocked || state.poster) {
            // History navigation can leave the cover without a pointer press.
            return stopDelivery();
        }
        if (prev.layout !== state.layout) {
            return finishDelivery();
        }
        if (prev.progress === state.progress) {
            return;
        }
        const { reading, page } = state.progress;
        if (!reading || !delivery.receive(page)) {
            stopDelivery();
        }
    }

    function updateSky(prev: SceneState, instant: boolean) {
        const { finished } = state.progress;
        const restart = prev.progress.finished && !finished;
        if (restart) {
            birds = new Birds(g);
        }
        change =
            instant || restart || poster.position !== Number(state.poster)
                ? null
                : reveal(g, umbrella.cordTip, sky, art);
        // Cover the new sky before the browser can paint between scene ticks.
        change?.(c, 0);
        poster.background(state.night, finished);
        if (prev.night && !state.night) {
            rain.uncoverPapers();
        }
        rain.hover = null;
        ribbon.hidden = true;
        water.engrave();
        if (finished && !prev.progress.finished) {
            flock("finish");
        }
    }

    function update(value: SceneState) {
        // Retiring a faded page renders React again without changing the scene.
        if (fields.every((key) => value[key] === state[key])) {
            return;
        }
        const prev = state;
        state = value;
        const resized = prev.layout !== state.layout;
        updateDelivery(prev);
        if (resized) {
            resize();
        }
        const instant =
            state.blocked || state.paused || interactionMotionIsInstant();
        // An old sky snapshot must never cover the moving poster.
        if (instant || prev.poster !== state.poster) {
            change = null;
        }
        if (prev.progress !== state.progress) {
            rain.setProgress(state.progress);
            ribbon.hidden = true;
        }
        playback();
        if (
            prev.night !== state.night ||
            state.progress.finished !== prev.progress.finished
        ) {
            updateSky(prev, instant);
        }
        if (prev.poster !== state.poster) {
            poster.set(state.poster, instant);
        }
        notesTarget = Number(state.notes && !state.poster);
        if (instant) {
            notesAlpha = notesTarget;
        }
        if (resized || instant) {
            draw();
        }
    }

    resize();
    still();
    for (const area of [copy, element(".landing-footer")]) {
        area.addEventListener(
            "pointerdown",
            (e) => {
                const button =
                    e.target instanceof Element && e.target.closest("button,a");
                if (!e.isPrimary || e.button !== 0 || !button) {
                    return;
                }
                if (area === copy) {
                    stopDelivery();
                }
                if (poster.active && !button.matches(".cover-brand")) {
                    actions.uncover();
                }
            },
            { signal },
        );
        // Reveal the page immediately if keyboard focus reaches its controls.
        area.addEventListener(
            "focusin",
            () => {
                if (area === copy) {
                    finishDelivery();
                }
                if (interactionMotionIsInstant()) {
                    if (poster.active) {
                        actions.uncover();
                    } else {
                        finishUncover();
                    }
                }
            },
            { signal },
        );
    }
    reader.addEventListener(
        "load",
        () => {
            water.engrave();
            still();
        },
        { signal },
    );
    document.addEventListener("visibilitychange", playback, { signal });
    printing.addEventListener("change", playback, { signal });
    listenToGestures(
        art,
        cord,
        ribbon,
        signal,
        () => ({ g, c, umbrella, birds, rain, water, poster, state, time }),
        { ...actions, deliver, still, flock, strike, sail },
    );
    playback();
    return {
        signal,
        update,
        cancelFlight() {
            if (delivery?.pendingPage === undefined) {
                return false;
            }
            stopDelivery();
            return true;
        },
        strike,
        flock,
        sail,
        dispose() {
            stopDelivery();
            lifecycle.abort();
            cancelAnimationFrame(frame);
            sea.dispose();
            audio.dispose();
        },
    };
}

// Peel away the old ink in a broken circle centred on the tassel.
function reveal(
    { w, h, dpr }: Geometry,
    { x, y }: Point,
    ...layers: HTMLCanvasElement[]
) {
    const plate = layer(w, h, dpr);
    for (const canvas of layers) {
        plate.drawImage(canvas, 0, 0, w, h);
    }
    const radius = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
    plate.globalCompositeOperation = "destination-out";
    let age = 0;
    return (c: Drawing, dt: number) => {
        age += dt;
        if (age >= 0.94) {
            return true;
        }
        const r = radius * easeInOut(age / 0.94);
        plate.beginPath();
        for (let i = 0; i < 196; i++) {
            const a = (i / 196) * tau;
            const offset =
                r +
                Math.sin(a * 23 + 1.6) * 7 +
                Math.sin(a * 41) * 4 +
                Math.sin(a * 107) * 3;
            plate.lineTo(x + Math.cos(a) * offset, y + Math.sin(a) * offset);
        }
        plate.closePath();
        plate.fill();
        c.drawImage(plate.canvas, 0, 0, w, h);
        return false;
    };
}
