import { assert } from "../../../../shared/assert";
import { interactionMotionIsInstant } from "../../../ui/motion";
import { Birds } from "./birds";
import { Umbrella } from "./canopy";
import { launchPlane } from "./delivery";
import {
    context,
    type Drawing,
    easeInOut,
    type Geometry,
    geometry,
    layer,
    type Point,
    physicsHz,
    place,
    tau,
} from "./drawing";
import { type Edition, stories } from "./edition";
import { listenToGestures } from "./gestures";
import { annotations } from "./notes";
import { Poster, PosterImage } from "./poster";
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
    account: boolean;
}

interface Actions {
    night(): void;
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
        assert(node, `Missing ${selector} in the rain illustration.`);
        return node;
    }
    const art = element<HTMLCanvasElement>(".rain-art");
    const sky = element<HTMLCanvasElement>(".rain-sky");
    const stock = element<HTMLCanvasElement>(".rain-grain");
    const reader = element<HTMLImageElement>(".rain-reader img");
    const copy = element(".rain-copy");
    const cord = element<HTMLButtonElement>(".rain-cord");
    const ribbon = element(".rain-ribbon");
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    const sea = new PosterImage(() => {
        poster.prepare();
        still();
    }, actions.uncover);
    const score = new Score();
    const type = new Typecase();
    const printing = matchMedia("print");
    const portrait = matchMedia("(max-aspect-ratio:1/1),(max-width:700px)");
    let state = initial;
    let form: HTMLElement | null;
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
        const { clientWidth: w, clientHeight: h } = root;
        if (!w || !h) {
            return;
        }
        const layout = form
            ? {
                  top: form.offsetTop,
                  bottom: h - form.offsetTop - form.offsetHeight,
                  right: form.offsetLeft + form.offsetWidth,
              }
            : undefined;
        if (
            g &&
            w === g.w &&
            h === g.h &&
            portrait.matches === g.portrait &&
            layout?.top === g.layout?.top &&
            layout?.bottom === g.layout?.bottom &&
            layout?.right === g.layout?.right
        ) {
            return;
        }
        finishDelivery();
        g = geometry(w, h, portrait.matches, devicePixelRatio, layout);
        place(root, g);
        c = context(art, w, h, g.dpr);
        grain(stock, g);
        poster = new Poster(g, context(sky, w, h, g.dpr), sea, root);
        poster.background(state.night, state.edition.finished);
        if (state.poster) {
            poster.set(true, true);
        }
        umbrella = new Umbrella(g);
        water = new Water(g, poster, reader);
        rain = new Rain(g, c, poster, water, state.edition.unread, type);
        birds = new Birds(g);
        change = null;
        ribbon.hidden = true;
        draw();
    }

    function draw(dt = 0) {
        const { night, paused, edition } = state;
        c.clearRect(0, 0, g.w, g.h);
        umbrella.tick(dt);
        // The cloth and the type exchange momentum on the same clock.
        const elapsed = dt * (night ? 0.67 : 1);
        const steps = Math.ceil(elapsed * physicsHz);
        for (let i = 0; i < steps; i++) {
            const step = elapsed / steps;
            umbrella.flex(step);
            if (!edition.finished) {
                rain.tick(step, time, umbrella);
            }
        }
        const opacity = birds.rainOpacity;
        if (opacity === 0 && rain.hover) {
            rain.hover = null;
            ribbon.hidden = true;
            art.style.cursor = "default";
        }
        if (!edition.finished) {
            rain.paint(state.account && g.portrait ? 0 : opacity);
        }
        poster.draw(c, dt, time, paused);
        water.surface(c, dt, time);
        poster.fold(c);
        umbrella.paint(c, time, night);
        if (!edition.finished) {
            rain.letters.paint(c, night, opacity);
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
            annotations(c, g, umbrella.cordTip, notesAlpha, edition);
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
            state.edition.unread.length / stories.length,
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
        if (state.paused || state.account) {
            draw();
        }
    }
    function flock() {
        played.clear();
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
            umbrella.note(panel);
            rain.note(x, umbrella.surface(x));
        }
        score.note(index);
        played.add(index);
        if (played.size === umbrella.panels.length) {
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
        if (state.account !== prev.account) {
            observeForm();
            resize();
        }
        const instant =
            state.account || state.paused || interactionMotionIsInstant();
        const finished = state.edition.finished;
        if (prev.edition !== state.edition) {
            if (delivery && !delivery.receive(state.edition.page)) {
                stopDelivery();
            }
            rain.setUnread(state.edition.unread);
            ribbon.hidden = true;
        }
        playback();
        if (prev.night !== state.night || finished !== prev.edition.finished) {
            const restart = prev.edition.finished && !finished;
            if (restart) {
                birds = new Birds(g);
            }
            change =
                instant || restart
                    ? null
                    : reveal(g, umbrella.cordTip, sky, art);
            poster.background(state.night, finished);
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
            poster.set(state.poster, instant);
            score.note(state.poster ? 5 : 3, 0.38);
            if (!state.paused) {
                score.note(state.poster ? 6 : 1, 0.26, 0.115);
            }
        }
        notesTarget = Number(state.notes && !state.poster);
        if (instant) {
            notesAlpha = notesTarget;
        }
        if (state.blocked || state.paused) {
            finishDelivery();
        }
        // Don't freeze a half-open poster behind the account screen.
        if (state.blocked && !prev.blocked) {
            finishUncover();
        }
        if (state.paused && !prev.paused) {
            change = null;
        }
        still();
    }

    const observer = new ResizeObserver(resize);
    function observeForm() {
        observer.disconnect();
        observer.observe(root);
        form =
            root
                .closest(".entry-page")
                ?.querySelector<HTMLElement>(".entry-account") ?? null;
        if (form) {
            observer.observe(form);
        }
    }
    observeForm();
    resize();
    for (const area of [copy, element(".rain-foot")]) {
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
                if (poster.active && !button.matches(".rain-brand")) {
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
    portrait.addEventListener("change", resize, { signal });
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
            observer.disconnect();
            cancelAnimationFrame(frame);
            sea.dispose();
            score.dispose();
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
