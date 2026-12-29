import wideSky from "./blue.webp";
import tallSky from "./blue-tall.webp";
import {
    clamp,
    type Drawing,
    easeInOut,
    type Geometry,
    gradient,
    layer,
    lerp,
    oval,
    paper,
    randomStream,
    tau,
} from "./drawing";
import { daySky, morningSky, nightSky, rainMask, shelter } from "./sky";

type Waterline = {
    canvas: HTMLCanvasElement;
    reflection: HTMLCanvasElement;
    rows: number;
};

// Reuse one decoded print across scene sizes and consecutive openings.
export class PosterImage {
    private src = "";
    image: ImageBitmap | null = null;
    private lifecycle: AbortController | null = null;

    constructor(
        private readonly ready: () => void,
        private readonly failed: () => void,
    ) {}

    async load(src: string) {
        if (this.src === src) {
            return;
        }
        this.dispose();
        this.src = src;
        this.lifecycle = new AbortController();
        const { signal } = this.lifecycle;
        let image: ImageBitmap;
        try {
            const response = await fetch(src, { signal });
            // A blob decodes off the main thread. An HTML image makes Chrome
            // decode synchronously when the drawing is first used by a canvas.
            image = await createImageBitmap(await response.blob());
        } catch {
            if (!signal.aborted) {
                this.src = "";
                this.failed();
            }
            return;
        }
        if (signal.aborted) {
            image.close();
            return;
        }
        this.image = image;
        this.ready();
    }

    dispose() {
        this.lifecycle?.abort();
        this.image?.close();
        this.image = null;
        this.src = "";
    }
}

// A blind unrolls from the scalloped hem. Only repaint the sky when
// the print settles, the light changes, or the viewport changes.
export class Poster {
    private plate: HTMLCanvasElement | null = null;
    private surface: Waterline | null = null;
    private readonly opening: Path2D;
    private readonly beam: CanvasGradient;
    private readonly clips: NodeListOf<HTMLElement>;
    private instant = false;
    active = false;
    position = 0;
    edge = 0;
    horizon: number;
    readonly wetArea: Path2D;
    night = false;
    private finished = false;
    constructor(
        private readonly g: Geometry,
        private readonly sky: Drawing,
        private readonly sea: PosterImage,
        private readonly root: HTMLElement,
    ) {
        const { x, R, rim, floor, s, h } = g;
        this.horizon = floor;
        this.wetArea = rainMask(g);
        this.clips = root.querySelectorAll(".rain-copy, .rain-foot");
        root.style.setProperty("--horizon", `${floor}px`);
        this.move(0);
        const opening = shelter(g);
        const rand = randomStream(761);
        const fringe = (i: number) => s * (rand() - 0.48) * Math.min(85, i * 3);
        const depth = Math.ceil(h - floor);
        for (let i = 1; i <= depth; i++) {
            opening.lineTo(x + R + fringe(i), floor + i);
        }
        for (let i = depth; i > 0; i--) {
            opening.lineTo(x - R + fringe(i), floor + i);
        }
        opening.closePath();
        this.opening = opening;
        this.beam = gradient(sky, rim, h, [
            [0, "#fedb90"],
            [0.42, "#ffe9b8"],
            [0.85, "#f9d991"],
            [1, "#f7b76a"],
        ]);
    }

    background(night = this.night, finished = this.finished) {
        this.night = night;
        this.finished = finished;
        const { sky: base, g } = this;
        if (this.night) {
            nightSky(base, g);
            base.fillStyle = this.beam;
            base.fill(this.opening);
        } else if (this.finished) {
            morningSky(base, g);
        } else {
            daySky(base, g);
        }
        if (this.position === 1 && this.plate) {
            base.drawImage(this.plate, 0, 0, g.w, g.h);
        }
    }
    set(active: boolean, instant: boolean) {
        this.active = active;
        this.instant = instant;
        if (active) {
            const src = this.g.w / this.g.h <= 2 / 3 ? tallSky : wideSky;
            void this.sea.load(src);
            this.prepare();
            if (!this.plate) {
                return;
            }
        }
        if (
            (instant || (!active && !this.plate)) &&
            this.position !== Number(active)
        ) {
            this.move(Number(active));
        } else if (!active && this.position === 1) {
            // Make keyboard focus available as soon as the paper starts to unroll.
            this.root.removeAttribute("data-covered");
        }
    }

    prepare() {
        if (this.active && !this.plate && this.sea.image) {
            this.plate = this.expose(this.sea.image);
            if (this.instant) {
                this.move(1);
            }
        }
    }

    private move(position: number) {
        const { g, root, plate } = this;
        const wasFull = this.position === 1;
        this.position = position;
        this.edge = lerp(g.rim - g.depth * 0.24, g.h, easeInOut(position));
        // The same edge clips the print and its hit targets until the poster covers both.
        for (const clip of this.clips) {
            clip.style.setProperty(
                "--poster-edge",
                position ? `${this.edge + 5}px` : "",
            );
        }
        root.toggleAttribute("data-covered", position === 1);
        // Keep the fully opened print on the static background layer.
        if (wasFull && position < 1) {
            this.background();
        } else if (position === 1 && plate) {
            this.sky.drawImage(plate, 0, 0, g.w, g.h);
        }
    }

    private expose(img: ImageBitmap) {
        const { w, h, x, R, rim, depth, floor, s, dpr, portrait } = this.g;
        const left = x - R,
            right = x + R,
            top = rim - depth * 0.225;
        const plate = layer(w, h, dpr);
        const rand = randomStream(761);
        const tw = R * 2,
            th = floor - top;
        const sw = img.width,
            sh = img.height;
        const focus = portrait ? 0.265 : 0.5;
        const fit = Math.max(tw / sw, th / sh);
        // Safari rejects an ImageBitmap crop with fractional overflow.
        const sourceWidth = Math.min(sw, tw / fit),
            sourceHeight = Math.min(sh, th / fit);
        const sx = (sw - sourceWidth) * focus,
            sy = sh - sourceHeight;
        // The sea starts 78 rows from the foot of the wide print and 104 on the tall one.
        // Keep the headland still and carry the print's grain past the reader's feet.
        const rows = sw > sh ? 78 : 104;
        const reach = rows * fit;
        const horizon = floor - reach;
        const waterHeight = h - horizon;
        this.horizon = horizon;
        // Keep native scrolling on the sky. The canvas handles drags across the whole sea.
        this.root.style.setProperty("--horizon", `${horizon}px`);
        plate.save();
        plate.clip(this.opening);
        plate.drawImage(
            img,
            sx,
            sy,
            sourceWidth,
            sourceHeight,
            left,
            top,
            tw,
            th,
        );
        plate.translate(0, horizon);
        const pad = 50 * s;
        // Crossfade irregular strips of the painted sea over its last few wavelets.
        const blend = reach * 0.48;
        for (let y = blend; y < waterHeight; ) {
            const near = (y - blend) / (waterHeight - blend);
            const thickness = (1.4 + 4.7 * rand()) * s * (0.72 + near * 1.65);
            const width = Math.min(
                sw,
                (tw + 2 * pad) / fit / (1 + near * 2 + rand() * 0.6),
            );
            const from = (sw - width) * rand();
            const sampleY = sh - rows * (0.25 + 0.53 * rand());
            plate.globalAlpha = clamp((y - blend) / (reach * 0.37));
            plate.drawImage(
                img,
                from,
                sampleY,
                width,
                thickness / fit / (1 + near),
                left - pad,
                y - 0.5,
                tw + 2 * pad,
                thickness + 1,
            );
            y += thickness;
        }
        plate.globalAlpha = 1;
        plate.fillStyle = gradient(plate, 0, waterHeight, [
            [0, "#18819700"],
            [0.52, "#218a9852"],
            [1, "#15697897"],
        ]);
        plate.fillRect(0, 0, w, waterHeight);
        // Sunlight breaks into short flecks in the distance and broad strokes up close.
        const count = (tw * waterHeight) / (150 * s * s);
        for (let i = 0; i < count; i++) {
            const near = rand();
            const y = near * waterHeight;
            const x = lerp(left - pad, right + pad, rand());
            const length = (1 + rand() ** 3 * (7 + near * 64)) * s;
            const color =
                rand() < 0.5 ? "#105b7a" : rand() < 0.38 ? paper : "#b7e0d7";
            const r = (0.24 + rand() ** 2 * (0.44 + near * 1.33)) * s;
            plate.globalAlpha = clamp(near * 4) * (0.08 + rand() * 0.63);
            oval(plate, x, y, length, r, color);
            if (length > 8 * s) {
                for (let j = 0; j < 4; j++) {
                    oval(
                        plate,
                        x + (rand() - 0.5) * length * 2.45,
                        y + (rand() - 0.5) * r * 2,
                        (1 + rand() * 5) * s,
                        r * (0.46 + rand()),
                        color,
                    );
                }
            }
        }
        plate.restore();
        return plate.canvas;
    }
    // Combine the water and reflected ink once. Both then follow the same waves.
    waterline(reflection: HTMLCanvasElement) {
        const g = this.g;
        if (!this.plate || !this.position || this.edge < this.horizon) {
            return null;
        }
        if (this.surface?.reflection !== reflection) {
            const { w, floor, R, s } = g;
            const unit = reflection.width / w;
            const rows = Math.round((floor - this.horizon) * unit);
            const sea = layer(reflection.width, rows + reflection.height);
            sea.drawImage(this.plate, 0, rows - Math.round(floor * unit));
            // Leave the two vertical edges pinned until they reach the pool.
            const inset = (w / 2 - R + 5 * s) * unit;
            sea.clearRect(0, 0, inset, rows);
            sea.clearRect(reflection.width - inset, 0, inset, rows);
            sea.drawImage(reflection, 0, rows);
            this.surface = { canvas: sea.canvas, reflection, rows };
        }
        return this.surface;
    }
    draw(c: Drawing, dt: number, t: number, paused: boolean) {
        const g = this.g;
        const target = Number(this.active);
        if (target === 0 && this.position === 0) {
            return;
        }
        if (!this.plate) {
            return;
        }
        const { w, h, x, R, rim, floor, s, portrait } = g;
        if (this.position !== target) {
            this.move(
                paused
                    ? target
                    : clamp(this.position + dt * (this.active ? 1.18 : -1.64)),
            );
        }
        if (!this.position) {
            return;
        }
        c.save();
        if (this.position < 1) {
            c.beginPath();
            c.rect(0, 0, w, this.edge);
            c.clip();
            c.drawImage(this.plate, 0, 0, w, h);
        }
        // A small group of ink gulls moves independently of the printed clouds.
        for (let i = 0; i < 4; i++) {
            const phi = t * 0.021 + i * 0.058 + 0.4;
            const xx =
                x + R * (0.17 + 0.48 * Math.cos(phi * tau)) + i * R * 0.075;
            const yy = lerp(
                rim,
                floor,
                0.24 + i * 0.055 + Math.sin(phi * tau) * 0.115,
            );
            const k =
                (portrait ? clamp(w / 730, 0.62, 1.32) : s) *
                (0.86 + 0.24 * Math.cos(i * 4.25));
            const beat = 6 * Math.sin(t * 3.1 + i);
            c.save();
            c.translate(xx, yy);
            c.scale(k, k);
            c.rotate(-0.08 * Math.sin(t + i));
            c.beginPath();
            c.moveTo(-14, -4 + beat);
            c.quadraticCurveTo(-3, -8, 0, 0);
            c.quadraticCurveTo(4, -9, 16, -5 + beat);
            c.quadraticCurveTo(6, -6, 0, 2.1);
            c.quadraticCurveTo(-4, -5, -14, -4 + beat);
            c.fillStyle = "#102842";
            c.fill();
            c.restore();
        }
        c.restore();
    }
    fold(c: Drawing) {
        const g = this.g;
        const p = this.position;
        if (p === 1 || p === 0) {
            return;
        }
        const y = this.edge;
        const { x, R, s } = g;
        const fold = clamp(Math.sin(p * Math.PI) * 45, 0, 12) * s;
        c.fillStyle = gradient(c, y - fold, y + fold, [
            [0, "#e1e6d3"],
            [0.31, "#fff9e7"],
            [0.64, "#c9c1a9"],
            [0.67, "#24130036"],
            [1, "#29180000"],
        ]);
        c.fillRect(x - R, y - fold, 2 * R, fold * 2);
    }
}
