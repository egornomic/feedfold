import { assert } from "../../../../shared/assert";
import { Birds } from "./birds";
import wideSky from "./blue.webp";
import tallSky from "./blue-tall.webp";
import { Umbrella } from "./canopy";
import { Delivery } from "./delivery";
import {
    clamp,
    context,
    type Drawing,
    type Geometry,
    geometry,
    layer,
    type Point,
    physicsHz,
    place,
    tau,
} from "./drawing";
import { type Edition, stories, unreadPages } from "./edition";
import { listenToGestures } from "./gestures";
import { annotations } from "./notes";
import { Poster } from "./poster";
import { Rain, type Strip } from "./rain";
import { Score } from "./score";
import { grain } from "./sky";
import { Typecase } from "./typecase";
import { Water } from "./water";

export interface SceneState {
    edition: Edition;
    night: boolean;
    poster: boolean;
    notes: boolean;
    sound: boolean;
    paused: boolean;
    blocked: boolean;
}

interface Actions {
    night(): void;
    uncover(): void;
    read(index: number): void;
}

type Reveal = Point & { old: Drawing; age: number; radius: number };
const frameInterval = 1000 / 60;

function sceneElements(root: HTMLElement) {
    const art = root.querySelector("canvas.rain-art");
    const sky = root.querySelector("canvas.rain-sky");
    const stock = root.querySelector("canvas.rain-grain");
    const reader = root.querySelector(".rain-reader img");
    const copy = root.querySelector(".rain-copy");
    const cord = root.querySelector(".rain-cord");
    const ribbon = root.querySelector(".rain-ribbon");
    assert(
        art instanceof HTMLCanvasElement &&
            sky instanceof HTMLCanvasElement &&
            stock instanceof HTMLCanvasElement &&
            reader instanceof HTMLImageElement &&
            copy instanceof HTMLElement &&
            cord instanceof HTMLButtonElement &&
            ribbon instanceof HTMLElement,
        "The rain illustration is incomplete.",
    );
    return { art, sky, stock, reader, copy, cord, ribbon };
}

// The scene owns one clock. React supplies reading and control state, never
// frame positions. Everything below belongs to this one mounted homepage.
export function mountScene(
    root: HTMLElement,
    initial: SceneState,
    actions: Actions,
) {
    const { art, sky, stock, reader, copy, cord, ribbon } = sceneElements(root);
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    const sea = new Image();
    const score = new Score();
    const type = new Typecase();
    const printing = matchMedia("print");
    const portrait = matchMedia("(max-aspect-ratio:1/1),(max-width:700px)");
    let state = initial;
    let g: Geometry,
        c: Drawing,
        umbrella: Umbrella,
        rain: Rain,
        water: Water,
        birds: Birds,
        poster: Poster;
    let frame = 0,
        last = 0,
        next = 0,
        time = 0,
        notesAlpha = 0,
        keys = 0;
    let change: Reveal | null = null;
    let delivery: Delivery | null = null;

    function stopDelivery() {
        delivery?.dispose();
        delivery = null;
    }

    function finishDelivery() {
        if (delivery && !delivery.opening) {
            actions.read(delivery.page);
        }
        stopDelivery();
    }

    function deliver(strip: Strip, y: number) {
        if (state.paused) {
            actions.read(strip.story);
            return;
        }
        if (state.poster) {
            actions.uncover();
        }
        delivery = new Delivery(root, copy, g, rain.lift(strip), y, delivery);
    }

    function resize() {
        const { clientWidth: w, clientHeight: h } = root;
        if (!w || !h) {
            return;
        }
        if (g && w === g.w && h === g.h && portrait.matches === g.portrait) {
            return;
        }
        finishDelivery();
        g = geometry(w, h, portrait.matches, devicePixelRatio);
        place(root, g);
        c = context(art, w, h, g.dpr);
        grain(stock, g);
        poster = new Poster(g, context(sky, w, h, g.dpr), sea, root, copy);
        poster.night = state.night;
        poster.finished = state.edition.finished;
        poster.background();
        if (state.poster) {
            showPoster(true);
        }
        umbrella = new Umbrella(g);
        water = new Water(g, poster, reader);
        rain = new Rain(g, c, poster, water, unreadPages(state.edition), type);
        birds = new Birds(g);
        change = null;
        ribbon.hidden = true;
        draw();
    }

    function showPoster(instant: boolean) {
        if (state.poster) {
            const src = g.w / g.h <= 2 / 3 ? tallSky : wideSky;
            const failed = sea.complete && !sea.naturalWidth;
            if (failed || sea.getAttribute("src") !== src) {
                sea.src = src;
            }
        }
        poster.set(state.poster, instant);
    }

    function draw(dt = 0) {
        c.clearRect(0, 0, g.w, g.h);
        umbrella.tick(dt);
        // The cloth and the type exchange momentum on the same clock.
        const elapsed = dt * (state.night ? 0.67 : 1);
        const steps = Math.ceil(elapsed * physicsHz);
        for (let i = 0; i < steps; i++) {
            const step = elapsed / steps;
            umbrella.flex(step);
            if (!state.edition.finished) {
                rain.tick(step, time, umbrella);
            }
        }
        const opacity = birds.rainOpacity;
        if (!state.edition.finished) {
            rain.paint(opacity);
        }
        poster.draw(c, dt, time, state.paused);
        water.surface(c, dt, time);
        poster.fold(c);
        umbrella.paint(c, time, state.night);
        if (!state.edition.finished) {
            rain.letters.paint(c, state.night, opacity);
        }
        water.paint(c, dt, time);
        birds.draw(c, dt, time, state.night);
        if (delivery?.draw(dt, actions.read)) {
            stopDelivery();
        }
        if (change && reveal(c, g, change, dt)) {
            change = null;
        }
        const target = Number(state.notes && !state.poster);
        notesAlpha = state.paused
            ? target
            : target + (notesAlpha - target) * Math.exp(-dt * 20);
        if (notesAlpha > 0.01) {
            annotations(
                c,
                g,
                umbrella.cordTip,
                notesAlpha,
                state.edition.page !== null,
                state.edition.finished,
                state.night,
            );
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
        const blocked = document.hidden || printing.matches || state.blocked;
        score.update(
            state.sound && !blocked,
            state.night,
            1 - state.edition.read.length / stories.length,
        );
        if (state.paused || blocked) {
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
    function flock() {
        keys = 0;
        if (!state.paused) {
            birds.release(rain.flock);
        }
        score.chord(false);
    }
    function strike(index: number, at?: number) {
        const panel = umbrella.panels[index];
        if (!panel) {
            return;
        }
        if (!state.paused) {
            const x = at ?? panel.m;
            umbrella.note(index, 1);
            rain.note(x, umbrella.surface(x));
        }
        score.note(index);
        keys |= 1 << index;
        if (keys === 127) {
            flock();
        }
    }
    function sail(x = g.w * 0.35, y = g.floor + (g.h - g.floor) * 0.45) {
        water.launch(x, y, state.paused);
        score.note(1, 0.27);
        still();
    }

    function update(value: SceneState) {
        const prev = state;
        state = value;
        const finished = state.edition.finished;
        if (prev.edition !== state.edition) {
            if (delivery) {
                const sheet = copy.querySelector("article");
                if (
                    delivery.opening &&
                    state.edition.page === delivery.page &&
                    sheet
                ) {
                    delivery.receive(sheet);
                } else {
                    stopDelivery();
                }
            }
            rain.setUnread(unreadPages(state.edition));
            ribbon.hidden = true;
        }
        playback();
        if (prev.night !== state.night || finished !== prev.edition.finished) {
            if (!state.paused) {
                const old = layer(g.w, g.h, g.dpr);
                old.drawImage(sky, 0, 0, g.w, g.h);
                old.drawImage(art, 0, 0, g.w, g.h);
                const { x, y } = umbrella.cordTip;
                change = {
                    old,
                    x,
                    y,
                    age: 0,
                    radius: Math.hypot(
                        Math.max(x, g.w - x),
                        Math.max(y, g.h - y),
                    ),
                };
            }
            poster.night = state.night;
            poster.finished = finished;
            poster.background();
            if (prev.night && !state.night) {
                rain.uncoverPapers();
            }
            rain.hover = null;
            ribbon.hidden = true;
            water.engrave();
            if (finished && !prev.edition.finished) {
                flock();
            } else {
                score.chord(!state.night);
            }
        }
        if (prev.poster !== state.poster) {
            if (state.poster) {
                stopDelivery();
            }
            showPoster(state.paused);
            score.note(state.poster ? 5 : 3, 0.38);
            if (!state.paused) {
                score.note(state.poster ? 6 : 1, 0.26, 0.115);
            }
        }
        if (state.blocked || state.paused) {
            finishDelivery();
        }
        if (state.paused && !prev.paused) {
            change = null;
        }
        still();
    }

    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(root);
    // Reveal the page immediately if keyboard focus reaches its controls.
    copy.addEventListener("focusin", finishDelivery, { signal });
    portrait.addEventListener("change", resize, { signal });
    reader.addEventListener(
        "load",
        () => {
            water.engrave();
            still();
        },
        { signal },
    );
    sea.addEventListener("load", still, { signal });
    sea.addEventListener("error", actions.uncover, { signal });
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
        update,
        cancelFlight() {
            if (!delivery || delivery.opening) {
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
            observer.disconnect();
            cancelAnimationFrame(frame);
            score.dispose();
        },
    };
}

// Peel away the old ink in a broken circle centred on the tassel.
function reveal(c: Drawing, g: Geometry, change: Reveal, dt: number) {
    change.age += dt;
    const p = clamp(change.age / 0.94);
    if (p === 1) {
        return true;
    }
    const r = change.radius * (0.5 - 0.5 * Math.cos(p * Math.PI));
    const plate = change.old;
    plate.globalCompositeOperation = "destination-out";
    plate.beginPath();
    for (let i = 0; i < 196; i++) {
        const a = (i / 196) * tau;
        const offset =
            r +
            Math.sin(a * 23 + 1.6) * 7 +
            Math.sin(a * 41) * 4 +
            Math.sin(a * 107) * 3;
        plate.lineTo(
            change.x + Math.cos(a) * offset,
            change.y + Math.sin(a) * offset,
        );
    }
    plate.closePath();
    plate.fill();
    c.drawImage(plate.canvas, 0, 0, g.w, g.h);
    return false;
}
