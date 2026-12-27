import {
    blue,
    circle,
    clamp,
    type Drawing,
    type Geometry,
    ink,
    layer,
    lerp,
    line,
    type Point,
    paper,
    physicsHz,
    polygon,
    randomStream,
    star,
} from "./drawing";

// A cut-paper dome with seven separately playable gores.
type Panel = {
    l: number;
    r: number;
    m: number;
    h: number;
    cloth: Path2D;
    glint: number;
};

// A damped string along the silhouette, pinned at the tips and the finial.
// Impacts spread to neighbouring samples. The drawing and the collision
// solver read the same moving edge.
const spans = 96;

export class Umbrella {
    private readonly sag = new Float32Array(spans + 1);
    private readonly velocity = new Float32Array(spans + 1);
    private moving = false;
    readonly panels: Panel[] = [];
    readonly cordTip: Point;
    private readonly hem: (x: number) => number;
    private cloth: HTMLCanvasElement;
    private silhouette: Path2D;
    private night = false;
    pull = 0;
    speed = 0;
    holding = false;
    hover = -1;
    constructor(private readonly g: Geometry) {
        this.hem = (t) =>
            g.rim - g.depth * 0.037 * (1 - ((t - g.x) / g.R) ** 2);

        for (const [i, r] of g.ribs.slice(1).entries()) {
            const l = g.ribs[i] ?? g.x - g.R;
            // One path for the cloth, its flash and the playable key.
            const cloth = new Path2D();
            cloth.moveTo(g.x, g.top);
            this.rib(cloth, l);
            cloth.lineTo(l, g.rim + 1);
            cloth.lineTo(r, g.rim + 1);
            cloth.lineTo(r, this.hem(r));
            this.rib(cloth, r, true);
            cloth.closePath();
            this.panels.push({
                glint: 0,
                l,
                r,
                m: (r + l) * 0.5,
                h: (r - l) * 0.14,
                cloth,
            });
        }
        this.silhouette = this.outline();
        this.cloth = this.weave(false);
        this.cordTip = { x: g.cordX, y: g.cordY };
    }
    private rib(
        path: Path2D | Drawing,
        at: number,
        reverse = false,
        offset = 0,
    ) {
        const { x, top, depth } = this.g;
        const dx = at - x;
        const p1: [number, number] = [x + dx * 0.53, top + depth * 0.035],
            p2: [number, number] = [at - dx * 0.09, top + depth * 0.49];
        if (reverse) {
            path.bezierCurveTo(...p2, ...p1, x, top);
        } else {
            path.bezierCurveTo(...p1, ...p2, at + offset, this.hem(at) + 1);
        }
    }
    keyAt(c: Drawing, px: number, py: number) {
        const { dpr, x } = this.g;
        const panel = this.panels.findIndex(({ cloth }) =>
            c.isPointInPath(cloth, px * dpr, py * dpr),
        );
        // The wedges outside the two outer seams belong to the edge keys.
        return panel < 0 ? (px < x ? 0 : 6) : panel;
    }
    private index(x: number) {
        return clamp(0.5 + (x - this.g.x) / (2 * this.g.R)) * spans;
    }
    private sample(values: Float32Array, x: number) {
        const at = this.index(x);
        const i = Math.floor(at);
        return lerp(values[i] ?? 0, values[i + 1] ?? 0, at - i);
    }
    speedAt(x: number) {
        return this.sample(this.velocity, x);
    }
    press(x: number, impulse: number) {
        const at = this.index(x);
        const center = Math.round(at);
        for (let i = center - 3; i <= center + 3; i++) {
            if (i <= 0 || i === spans / 2 || i >= spans) {
                continue;
            }
            const weight = 0.5 + 0.5 * Math.cos(((i - at) * Math.PI) / 3.5);
            this.velocity[i] = (this.velocity[i] ?? 0) + impulse * weight;
        }
        this.moving = true;
    }
    note(i: number, weight: number) {
        const p = this.panels[i];
        if (p) {
            this.press(p.m, weight * 95 * this.g.s);
            p.glint = weight;
        }
    }

    private flex(dt: number) {
        const y = this.sag,
            v = this.velocity;
        let active = false;
        // Solve velocities together before moving the cloth. Short steps keep
        // the tension stable on a 30 Hz display and after a missed frame.
        for (let i = 1; i < spans; i++) {
            if (i === spans / 2) {
                continue;
            }
            const displacement = y[i] ?? 0;
            const bend = (y[i - 1] ?? 0) + (y[i + 1] ?? 0) - 2 * displacement;
            const speed = v[i] ?? 0;
            v[i] = speed + dt * (2700 * bend - 330 * displacement - 17 * speed);
        }
        for (let i = 1; i < spans; i++) {
            const speed = v[i] ?? 0;
            const depth = (y[i] ?? 0) + speed * dt;
            y[i] = depth;
            active ||= Math.abs(speed) > 0.1 || Math.abs(depth) > 0.01;
        }
        if (!active) {
            y.fill(0);
            v.fill(0);
        }
        this.moving = active;
    }

    tick(dt: number) {
        for (const p of this.panels) {
            if (p.glint) {
                p.glint = p.glint < 0.01 ? 0 : p.glint * Math.exp(-dt * 3.8);
            }
        }
        if (this.moving && dt) {
            const steps = Math.ceil(dt * physicsHz);
            for (let i = 0; i < steps; i++) {
                this.flex(dt / steps);
            }
            this.silhouette = this.outline();
        }
        if (!this.holding) {
            this.speed += (-this.pull * 350 - this.speed * 23) * dt;
            this.pull += this.speed * dt;
        }
    }
    surface(px: number) {
        return this.g.heightAt(px) + this.sample(this.sag, px);
    }
    slope(px: number, width: number) {
        return (
            (this.surface(px + width / 2) - this.surface(px - width / 2)) /
            width
        );
    }
    private outline() {
        const { x, R, rim } = this.g;
        const c = new Path2D();
        c.moveTo(x - R, rim);
        for (const { l, r } of this.panels) {
            const n = 48;
            for (let j = 1; j <= n; j++) {
                const f = j / n,
                    at = lerp(l, r, f);
                c.lineTo(
                    at,
                    this.surface(at) +
                        0.32 * Math.sin(at * 1.63) +
                        0.25 * Math.sin(at * 0.26),
                );
            }
        }
        for (const { l, r, h } of this.panels.toReversed()) {
            c.quadraticCurveTo(
                (l + r) * 0.5,
                this.hem((l + r) * 0.5) - h * 1.38,
                l,
                this.hem(l),
            );
        }
        c.closePath();
        return c;
    }

    // Cache the fabric, stitches and grain. Only the cut edge and highlights
    // respond to pressure. A change of light is the only reason to re-ink it.
    private weave(night: boolean) {
        const { w, x, top, rim, s, depth, dpr, ribs } = this.g;
        const c = layer(w, depth + 12 * s, dpr);
        c.translate(0, -top + 6 * s);
        const colors = night
            ? [
                  "#172645",
                  "#1b3050",
                  "#193052",
                  "#1d3657",
                  "#172b47",
                  "#14273f",
                  "#102139",
              ]
            : [
                  "#142723",
                  "#192c27",
                  "#142623",
                  "#12211e",
                  "#101e1c",
                  "#0c1a19",
                  "#0c1918",
              ];
        c.fillStyle = night ? "#0c182b" : ink;
        c.fillRect(0, top - 6 * s, w, rim - top + 12 * s);
        for (const [i, p] of this.panels.entries()) {
            c.fillStyle = colors[i] ?? ink;
            c.fill(p.cloth);
        }
        const rand = randomStream(12051);
        c.fillStyle = "#ffefd5";
        for (let i = 0; i < (this.g.R * depth) / 69; i++) {
            const left = x + (rand() * 2 - 1) * this.g.R;
            const y = top + rand() * depth;
            const r = (rand() ** 3 * 1.25 + 0.15) * s;
            c.globalAlpha = rand() * 0.32;
            c.fillRect(left, y, r, r * 0.8);
        }
        c.globalAlpha = 1;
        for (let i = 0; i < 280; i++) {
            const y = top + rand() * depth;
            const f = rand() * 2 - 1;
            const a = x + this.g.R * f;
            line(
                c,
                a,
                y,
                a + (rand() - 0.5) * 6 + f * 9,
                y + rand() * 3,
                (rand() + 0.14) * 0.48,
                "#f8f6df1b",
            );
        }
        for (const at of ribs.slice(1, -1)) {
            c.beginPath();
            c.moveTo(x, top);
            this.rib(c, at);
            c.lineWidth = 0.92 * s;
            c.strokeStyle = "#f9ebc6d6";
            c.stroke();
            c.beginPath();
            c.moveTo(x, top);
            this.rib(c, at, false, 3 * s);
            c.lineWidth = 0.62 * s;
            c.strokeStyle = "#f9ebc642";
            c.setLineDash([2.4 * s, 2.4 * s]);
            c.stroke();
            c.setLineDash([]);
        }
        for (const { l, r, h, m } of this.panels) {
            c.beginPath();
            c.moveTo(l, this.hem(l) - 5 * s);
            c.quadraticCurveTo(
                m,
                this.hem(m) - h * 1.38 - 5 * s,
                r,
                this.hem(r) - 5 * s,
            );
            c.lineWidth = 0.9 * s;
            c.strokeStyle = "#fff0c490";
            c.stroke();
            c.setLineDash([2, 4]);
            c.translate(0, -2.5 * s);
            c.strokeStyle = "#fff0c474";
            c.stroke();
            c.translate(0, 2.5 * s);
            c.setLineDash([]);
        }

        return c.canvas;
    }
    paint(c: Drawing, time: number, night: boolean) {
        const { g } = this;
        const { post, x, ribs, s, rim, floor, top, portrait } = g;
        const width = s * (portrait ? 3.9 : 4.3);
        const black = night ? "#0c182b" : ink;
        // The pole is anchored to the last panel, directly behind the reader.
        line(
            c,
            post,
            g.heightAt(post) + 4 * s,
            post - 0.6 * s,
            floor,
            width,
            black,
        );
        line(
            c,
            post - 0.9 * s,
            rim,
            post - 1.6 * s,
            floor,
            0.6 * s,
            "#ffffff50",
        );
        for (const p of [0.05, 0.69, 0.985]) {
            const y = lerp(rim, floor, p);
            c.fillStyle = black;
            c.fillRect(post - width * 0.93, y, width * 1.65, width * 2.7);
            line(
                c,
                post - width * 0.81,
                y + width * 0.62,
                post + width * 0.73,
                y + width * 0.62,
                0.8 * s,
                "#efca81",
            );
        }
        this.drawString(c, time, night);
        c.save();
        if (night !== this.night) {
            this.night = night;
            this.cloth = this.weave(night);
        }
        c.clip(this.silhouette);
        c.drawImage(this.cloth, 0, top - 6 * s, g.w, g.depth + 12 * s);
        for (const panel of this.panels) {
            if (panel.glint <= 0.01) {
                continue;
            }
            c.globalAlpha = clamp(panel.glint) * 0.82;
            c.fillStyle = night ? "#f7b157" : "#174acc";
            c.fill(panel.cloth);
        }
        c.globalAlpha = 1;
        if (night) {
            constellations(c, g, time);
        }
        c.restore();
        for (const at of ribs) {
            circle(c, at, this.hem(at), 2.1 * s, black);
            circle(c, at - 0.5 * s, this.hem(at) - s, 0.65 * s, paper);
        }
        polygon(
            c,
            [
                [x - 4 * s, top + 1],
                [x - 1.5 * s, top - 12 * s],
                [x + 1.5 * s, top - 12 * s],
                [x + 4 * s, top + 1],
            ],
            black,
        );
        circle(c, x, top - 12 * s, 2.5 * s, black);
        line(
            c,
            x - 2 * s,
            top - 4 * s,
            x + 2 * s,
            top - 4 * s,
            1.3 * s,
            "#dfb168",
        );
    }
    private drawString(c: Drawing, t: number, night: boolean) {
        const { cordX, cordY, rim, s, portrait } = this.g;
        const sway = (Math.sin(t * 1.85) * 4 + 2 * Math.sin(t * 3.3)) * s;
        const x = cordX + (this.holding ? 0 : sway),
            y = cordY + this.pull;
        const k = portrait ? 0.83 : s;
        c.beginPath();
        c.moveTo(cordX, Math.max(rim - 24 * k, this.g.heightAt(cordX) + 3 * k));
        c.quadraticCurveTo(cordX - sway * 0.32, (y + rim) * 0.5, x, y);
        c.lineWidth = 1.2 * k;
        c.strokeStyle = night ? "#965316" : ink;
        c.stroke();
        c.save();
        c.translate(x, y);
        c.rotate(this.holding ? 0 : -sway * 0.029);
        circle(c, 0, 0, 3.8 * k, night ? "#c86c1d" : blue);
        circle(c, 0, -6 * k, 1.7 * k, ink);
        for (let i = -5; i <= 5; i++) {
            line(
                c,
                i * 0.33 * k,
                3 * k,
                i * k,
                18 * k - Math.abs(i) * 0.45 * k,
                k,
                night ? "#b24a1f" : blue,
            );
        }
        line(c, -2.8 * k, 5 * k, 2.8 * k, 5 * k, 1.4 * k, ink);
        c.restore();
        this.cordTip.x = x;
        this.cordTip.y = y;
    }
}

function constellations(c: Drawing, g: Geometry, t: number) {
    const { x, R, top, s, depth } = g;
    // Positions are in umbrella coordinates. A six-star F hides among the other figures.
    const maps: [number, number][][] = [
        [
            [-0.85, 0.81],
            [-0.72, 0.59],
            [-0.57, 0.71],
            [-0.42, 0.51],
            [-0.3, 0.57],
        ],
        [
            [-0.28, 0.48],
            [-0.17, 0.23],
            [-0.06, 0.4],
            [0.078, 0.24],
            [0.14, 0.42],
            [0.25, 0.33],
        ],
        [
            [0.48, 0.77],
            [0.48, 0.56],
            [0.48, 0.35],
            [0.55, 0.35],
            [0.62, 0.35],
            [0.55, 0.56],
        ],
        [
            [0.67, 0.67],
            [0.74, 0.56],
            [0.76, 0.75],
            [0.85, 0.78],
        ],
    ];
    for (const [j, map] of maps.entries()) {
        const points = map.map(([a, b]): [number, number] => [
            x + a * R,
            top + b * depth,
        ]);
        for (let i = 1; i < points.length; i++) {
            const left = j === 2 && i === 5 ? 1 : i - 1;
            const start = points[left];
            const end = points[i];
            if (start && end) {
                line(c, ...start, ...end, 0.8 * s, "#ffe5a256");
            }
        }
        for (const [k, [a, b]] of points.entries()) {
            const amp = 1 + 0.22 * Math.sin(t * 1.6 + j * 3 + k * 0.8);
            star(c, a, b, amp * s * (k % 2 ? 3.5 : 5.4), "#ffdf95");
        }
    }
}
