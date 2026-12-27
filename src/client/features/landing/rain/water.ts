import {
    blue,
    clamp,
    type Drawing,
    type Geometry,
    ink,
    layer,
    line,
    oval,
    paper,
    polygon,
    randomStream,
} from "./drawing";
import type { Poster } from "./poster";

// The puddle is a reflected print cut into horizontal strokes. Each
// impact launches an expanding elliptical wave across those strokes.
interface Wave {
    x: number;
    y: number;
    age: number;
    amp: number;
    radius: number;
    strength: number;
    fade: number;
    lifetime: number;
}
interface Boat {
    x: number;
    y: number;
    life: number;
    v: number;
}

const foreshortening = 0.14;
export class Water {
    private waves: Wave[] = [];
    private boats: Boat[] = [];
    private step: number;
    private bends: Float32Array;
    private print: HTMLCanvasElement;
    constructor(
        private readonly g: Geometry,
        private readonly poster: Poster,
        private readonly reader: HTMLImageElement,
    ) {
        // Adjacent strips share integer pixel boundaries even on a scaled display.
        this.step = Math.round(24 * g.s * g.dpr) / g.dpr;
        this.bends = new Float32Array(Math.round(g.w / this.step));
        this.print = this.reflection();
    }
    engrave() {
        this.print = this.reflection();
    }
    private reflection() {
        const { night } = this.poster;
        const { w, h, floor, s, post, rh, rw, rx, ry, dpr } = this.g;
        const c = layer(w, h - floor + 4, dpr),
            rand = randomStream(1840);
        const color = night ? "#12223e" : ink;
        const light = night ? "#b8c2c2" : paper;
        const depth = h - floor;
        // The broken waterline is made of clusters of incised marks.
        const areas: [number, number, number][] = [
            [post - rw * 0.395, rw * 0.79, 0.42],
            [post, 24 * s, 0.76],
            [w * 0.28, w * 0.175, 0.29],
            [w * 0.07, w * 0.05, 0.48],
            [w * 0.93, w * 0.09, 0.53],
        ];
        for (const [x, r, weight] of areas) {
            for (let j = 0; j < 90; j++) {
                const dy = rand() ** 1.6 * depth;
                const dx = (rand() + rand() - 1) * (r + dy * 0.59);
                const size = rand() ** 3 * r * 0.4;
                c.globalAlpha = rand() * weight;
                oval(
                    c,
                    x + dx,
                    dy,
                    size + s,
                    (rand() ** 3 * 1.41 + 0.38) * s,
                    color,
                );
            }
        }
        c.save();
        c.scale(1, -0.54);
        const img = this.reader;
        c.globalAlpha = 0.87;
        if (img.naturalWidth) {
            c.drawImage(img, rx, ry - floor, rw, rh);
        }
        line(c, post, 1, post, -h, 5 * s, color);
        c.restore();
        for (let i = 0; i < 220; i++) {
            const dx = post - rw * (rand() - 0.06);
            const y = rand() * depth;
            const length = (rand() ** 2 * 0.18 + 0.005) * rw;
            c.globalAlpha = rand() ** 0.7;
            oval(
                c,
                dx,
                y,
                length,
                s * (0.42 + rand() ** 3 * 2.35),
                rand() < 0.65 ? light : color,
            );
        }
        return c.canvas;
    }
    touch(x: number, y: number, amplitude = 1, lifetime = 1.75) {
        this.waves.push({
            x,
            y,
            age: 0,
            amp: amplitude,
            radius: 0,
            strength: 0,
            fade: 1,
            lifetime,
        });
    }
    // Nearby letters share a wavelet. Keep the whole ring in front of the
    // shoreline even as it expands. Pointer waves use the actual touch point.
    impact(x: number, y: number, amplitude: number) {
        if (
            this.waves.some(
                (w) => w.age < 0.34 && Math.abs(w.x - x) < 72 * this.g.s,
            )
        ) {
            return;
        }
        this.touch(x, y, amplitude, 0.82);
    }
    launch(x: number, y: number, paused: boolean) {
        const { w, h, floor, s } = this.g;
        if (this.boats.length >= 5) {
            this.boats.shift();
        }
        y = clamp(y, floor + 9, h - 7);
        if (!paused) {
            this.touch(x, y, 2.1);
        }
        const dir = x > w * 0.6 ? -1 : 1;
        this.boats.push({
            x,
            y,
            v: dir * (12 + Math.random() * 12) * s,
            life: paused ? 0.4 : 0,
        });
    }
    private boat(c: Drawing, b: Boat, t: number, night: boolean) {
        const { s } = this.g;
        const bob = Math.sin(t * 2.9 + b.x * 0.016);
        const m = Math.min(1, b.life * 4);
        const fade = clamp((25 - b.life) * 0.6);
        c.save();
        c.translate(b.x, b.y + bob * 1.43);
        c.scale(s * m, s * m);
        c.rotate(0.064 * bob);
        c.globalAlpha = fade;
        const dark = night ? "#0c1932" : ink;
        const light = night ? "#ffd781" : paper;
        const spot = night ? "#f68f33" : blue;
        oval(c, 0, 1.3, 25, 0.75, dark);
        polygon(
            c,
            [
                [-21, -3],
                [0, -23],
                [20, -3],
            ],
            dark,
        );
        polygon(
            c,
            [
                [-18, -3],
                [0, -22],
                [0, -3],
            ],
            light,
        );
        polygon(
            c,
            [
                [0, -22],
                [18, -3],
                [0, -3],
            ],
            spot,
        );
        polygon(
            c,
            [
                [-31, -14],
                [17, -2],
                [-16, 0],
            ],
            dark,
        );
        polygon(
            c,
            [
                [30, -15],
                [16, 0],
                [-16, 0],
            ],
            spot,
        );
        line(c, -13, -0.7, 30, -15, 0.82, light);
        for (let j = 1; j < 5; j++) {
            line(c, -16 + j * 1.8, -6 - j * 2.4, -3, -6 - j * 2.4, 0.75, dark);
        }
        c.globalAlpha = fade * 0.48;
        for (let k = 0; k < 6; k++) {
            oval(
                c,
                Math.sin(t * 2 + k * 8) * 3,
                3 + k * 2,
                20 - k * 3,
                0.74,
                k % 2 ? spot : dark,
            );
        }
        c.restore();
    }
    // A ripple bends just the part of the reflection that its ring passes over.
    // Interpolate between sample points and draw undisturbed stretches in one pass.
    private reflect(
        c: Drawing,
        print: HTMLCanvasElement,
        row: number,
        height: number,
        y: number,
        drift: number,
    ) {
        const { w, s } = this.g;
        const { step, bends } = this;
        const unit = print.width / w;
        const spread = 36 * s;
        bends.fill(0);
        // Once a wave can move the print by less than a tenth of a
        // physical pixel, its ring can finish fading without bending it.
        const threshold = 0.1 / (3 * s * unit);
        for (const wave of this.waves) {
            if (wave.strength < threshold) {
                continue;
            }
            const dy = (y - wave.y) / foreshortening;
            const reach = wave.radius + spread;
            if (Math.abs(dy) >= reach) {
                continue;
            }
            const extent = Math.sqrt(reach * reach - dy * dy);
            const left = Math.max(1, Math.ceil((wave.x - extent) / step));
            const right = Math.min(
                bends.length - 1,
                Math.floor((wave.x + extent) / step),
            );
            for (let i = left; i <= right; i++) {
                const d = Math.hypot(i * step - wave.x, dy);
                const phase = (d - wave.radius) / spread;
                if (Math.abs(phase) < 1) {
                    bends[i] =
                        (bends[i] ?? 0) +
                        wave.strength *
                            Math.sin(phase * Math.PI) *
                            (1 - phase * phase) ** 2;
                }
            }
        }
        for (let i = 1; i < bends.length; i++) {
            if (Math.abs(bends[i] ?? 0) < threshold) {
                bends[i] = 0;
            }
        }
        let from = 0;
        let srcX = -drift;
        for (let i = 1; i <= bends.length; i++) {
            const end = i === bends.length;
            // Pin a still sample on BOTH sides of each bend. Otherwise the
            // first tilted strip stretches all the way to the left bank.
            if (!end && !bends[i - 1] && !bends[i] && !bends[i + 1]) {
                continue;
            }
            const to = end ? w : i * step;
            const srcEnd =
                to - drift - (end ? 0 : 3 * s * Math.tanh(bends[i] ?? 0));
            c.drawImage(
                print,
                srcX * unit,
                row,
                (srcEnd - srcX) * unit,
                height,
                from,
                y,
                to - from,
                (height + 0.48) / unit,
            );
            from = to;
            srcX = srcEnd;
        }
    }
    surface(c: Drawing, dt: number, t: number) {
        const { w, h, s, floor } = this.g;
        for (let i = this.waves.length - 1; i >= 0; i--) {
            const wave = this.waves[i];
            if (!wave) {
                continue;
            }
            wave.age += dt;
            const rolledAway =
                wave.y < floor &&
                (!this.poster.position || wave.y > this.poster.edge);
            if (wave.age >= wave.lifetime || rolledAway) {
                this.waves.splice(i, 1);
                continue;
            }
            wave.radius = wave.age * 86 * s * wave.amp ** 0.4 + 3;
            wave.fade = 1 - wave.age / wave.lifetime;
            wave.strength = wave.amp * clamp(wave.age * 10) * wave.fade ** 2;
        }

        // The sea and the reflection move together, with less drift near the horizon.
        const sea = this.poster.waterline(this.print);
        const rows = sea?.rows ?? 0;
        const unit = this.print.width / w;
        // Row zero stays at the reader's feet, even as the sky rolls away.
        for (let row = -rows; row < this.print.height; ) {
            const d = row / unit;
            const y = floor + d;
            const blueWater = sea && y < this.poster.edge;
            if (row < 0 && !blueWater) {
                row = 0;
                continue;
            }
            const swell =
                row < 0
                    ? 1.2 * (1 + row / rows) ** 1.4
                    : 1.2 + (d / (h - floor)) * 12;
            const dx =
                swell *
                (0.86 * Math.sin(d * 0.18 + t * 1.86) +
                    0.55 * Math.cos(d * 0.55 - t * 2.42) +
                    0.45 * Math.sin(row * 7.23 + t * 0.84));
            const size =
                1 + Math.floor((1 + Math.cos(row * 17.23)) * 0.85 * unit);
            const chunk = Math.min(
                size,
                (row < 0 ? 0 : this.print.height) - row,
            );
            const src = blueWater ? sea.canvas : this.print;
            this.reflect(
                c,
                src,
                blueWater ? rows + row : row,
                chunk,
                y,
                dx * s,
            );
            row += chunk;
        }
    }
    paint(c: Drawing, dt: number, t: number) {
        const { w, h, x, R, s, floor } = this.g;
        const { position, edge, horizon, night } = this.poster;
        const shade = night ? "#1a2b47" : ink;

        // Only the water moves. The skyline on either side ends at the
        // reader's feet, even when the painted sea is visible farther up.
        c.save();
        c.beginPath();
        c.rect(0, floor, w, h - floor);
        if (position && edge > horizon) {
            c.rect(x - R, horizon, 2 * R, Math.min(edge, floor) - horizon);
        }
        c.clip();
        for (const wave of this.waves) {
            const r = wave.radius;
            const rings = wave.lifetime < 1 ? 2 : 3;
            c.save();
            for (let k = 0; k < rings; k++) {
                if (r < k * 14) {
                    break;
                }
                const radius = r - k * 14;
                c.globalAlpha = clamp(wave.fade * wave.amp * (0.58 - k * 0.17));
                c.lineWidth = (1.1 - k * 0.19) * s;
                c.strokeStyle = shade;
                c.beginPath();
                c.ellipse(
                    wave.x,
                    wave.y,
                    radius,
                    radius * foreshortening,
                    0,
                    0.12 + k,
                    0.12 + k + 5.23,
                );
                c.stroke();
                c.beginPath();
                c.ellipse(
                    wave.x,
                    wave.y + 1.25,
                    radius,
                    radius * foreshortening,
                    0,
                    1,
                    4.6,
                );
                c.strokeStyle = paper;
                c.stroke();
            }
            c.restore();
        }
        c.restore();
        for (let i = this.boats.length - 1; i >= 0; i--) {
            const b = this.boats[i];
            if (!b) {
                continue;
            }
            b.life += dt;
            b.x += b.v * dt;
            if (b.life > 25 || b.x < -45 || b.x > w + 45) {
                this.boats.splice(i, 1);
                continue;
            }
            this.boat(c, b, t, night);
        }
    }
}
