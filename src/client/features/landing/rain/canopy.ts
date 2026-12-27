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
    polygon,
    randomStream,
    star,
} from "./drawing";

type Stitch = Point & { rest: number; blend: number; offset: number };
type Rib = { x: number; down: Stitch[]; up: Stitch[] };

// A cut-paper dome with seven separately playable gores.
type Panel = {
    left: Rib;
    right: Rib;
    m: number;
    h: number;
    cloth: Path2D;
    glint: number;
};

// A damped string along the silhouette, pinned at the tips and the finial.
// Impacts spread to neighbouring samples. The drawing and the collision
// solver read the same moving edge.
const spans = 96;
const daylight = [
    "#142723",
    "#192c27",
    "#142623",
    "#12211e",
    "#101e1c",
    "#0c1a19",
    "#0c1918",
];
const moonlight = [
    "#172645",
    "#1b3050",
    "#193052",
    "#1d3657",
    "#172b47",
    "#14273f",
    "#102139",
];

export class Umbrella {
    private readonly sag = new Float32Array(spans + 1);
    private readonly velocity = new Float32Array(spans + 1);
    private readonly drape = new Float32Array(spans + 1);
    private moving = false;
    readonly panels: Panel[] = [];
    readonly cordTip: Point;
    private readonly grain: HTMLCanvasElement;
    private readonly knots: Stitch[] = [];
    private readonly stars: Point[][];
    private silhouette: Path2D | null = null;
    private seams = new Path2D();
    private stitches = new Path2D();
    private scallops = new Path2D();
    pull = 0;
    speed = 0;
    holding = false;
    hover = -1;
    constructor(private readonly g: Geometry) {
        let left = this.rib(g.x - g.R);
        for (const x of g.ribs.slice(1)) {
            const right = this.rib(x);
            this.panels.push({
                glint: 0,
                left,
                right,
                m: (x + left.x) * 0.5,
                h: (x - left.x) * 0.14,
                cloth: new Path2D(),
            });
            left = right;
        }
        this.stars = constellations.map((map) =>
            map.map(([a, b]) =>
                this.stitch(g.x + a * g.R, g.top + b * g.depth),
            ),
        );
        this.grain = this.weave();
        this.cordTip = { x: g.cordX, y: g.cordY };
    }
    private restHem(at: number) {
        const { x, R, rim, depth } = this.g;
        return rim - depth * 0.037 * (1 - ((at - x) / R) ** 2);
    }
    private hem(at: number) {
        return this.restHem(at) + this.sample(this.drape, at);
    }

    // Each point keeps its place between the loaded edge and the hem.
    // Work out its rest position and attachment only once, on resize.
    private stitch(x: number, y: number, offset = 0) {
        const top = this.g.heightAt(x);
        const blend = clamp((y - top) / Math.max(1, this.restHem(x) - top));
        const point = { x, y, rest: y, blend, offset };
        this.knots.push(point);
        return point;
    }
    private rib(at: number): Rib {
        const { x, top, depth, s } = this.g;
        const height = this.restHem(at) - top;
        const down = Array.from({ length: 33 }, (_, i) => {
            const t = i / 32;
            const a = 3 * t * (1 - t) ** 2,
                b = 3 * t * t * (1 - t),
                end = t * t * t;
            return this.stitch(
                x + (at - x) * (0.53 * a + 0.91 * b + end),
                top + depth * (0.035 * a + 0.49 * b) + height * end,
                3 * s * t,
            );
        });
        // Adjacent panels traverse the same seam in opposite directions.
        return { x: at, down, up: down.toReversed() };
    }
    private get shape() {
        this.silhouette ??= this.outline();
        return this.silhouette;
    }
    covers(c: Drawing, px: number, py: number) {
        const { dpr } = this.g;
        return c.isPointInPath(this.shape, px * dpr, py * dpr);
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
        // The end caps take more of the load as the fabric narrows to a tip.
        const give = Math.min(1, at / 10, (spans - at) / 10);
        impulse *= give * give;
        for (let i = center - 5; i <= center + 5; i++) {
            if (i <= 0 || i === spans / 2 || i >= spans) {
                continue;
            }
            const weight = 0.5 + 0.5 * Math.cos(((i - at) * Math.PI) / 5.5);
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

    flex(dt: number) {
        if (!this.moving) {
            return;
        }
        this.silhouette = null;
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
            v[i] = speed + dt * (2900 * bend - 176 * displacement - 12 * speed);
        }
        // The seam transmits the pull to the heavier stitched hem a beat later.
        const follow = 1 - Math.exp(-dt * 14);
        for (let i = 1; i < spans; i++) {
            const speed = v[i] ?? 0;
            const depth = (y[i] ?? 0) + speed * dt;
            y[i] = depth;
            this.drape[i] = lerp(this.drape[i] ?? 0, depth * 0.42, follow);
            active ||= Math.abs(speed) > 0.1 || Math.abs(depth) > 0.01;
        }
        if (!active) {
            y.fill(0);
            v.fill(0);
            this.drape.fill(0);
        }
        this.moving = active;
    }

    tick(dt: number) {
        for (const p of this.panels) {
            if (p.glint) {
                p.glint = p.glint < 0.01 ? 0 : p.glint * Math.exp(-dt * 3.8);
            }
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
        const { x, R, top, rim } = this.g;
        for (const p of this.knots) {
            p.y =
                p.rest +
                lerp(
                    this.sample(this.sag, p.x),
                    this.sample(this.drape, p.x),
                    p.blend,
                );
        }
        const c = new Path2D();
        const seams = new Path2D(),
            stitches = new Path2D(),
            scallops = new Path2D();
        c.moveTo(x - R, rim);
        for (const panel of this.panels) {
            const { left, right, h, m } = panel;
            const l = left.x,
                r = right.x;
            const middle = this.hem(m) - h * 1.38;
            const end = this.hem(r);
            const cloth = new Path2D();
            cloth.moveTo(x, top);
            for (const p of left.down) {
                cloth.lineTo(p.x, p.y);
            }
            cloth.quadraticCurveTo(m, middle, r, end);
            for (const p of right.up) {
                cloth.lineTo(p.x, p.y);
            }
            cloth.closePath();
            panel.cloth = cloth;
            if (r < x + R) {
                seams.moveTo(x, top);
                stitches.moveTo(x, top);
                for (const p of right.down) {
                    seams.lineTo(p.x, p.y);
                    stitches.lineTo(p.x + p.offset, p.y);
                }
            }
            scallops.moveTo(l, this.hem(l));
            scallops.quadraticCurveTo(m, middle, r, end);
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
        for (const { left, m, h } of this.panels.toReversed()) {
            c.quadraticCurveTo(
                m,
                this.hem(m) - h * 1.38,
                left.x,
                this.hem(left.x),
            );
        }
        c.closePath();
        this.seams = seams;
        this.stitches = stitches;
        this.scallops = scallops;
        return c;
    }

    // Only the paper grain is static. Ink the curves over it in a single
    // stroke per line style, regardless of how many panels are moving.
    private weave() {
        const { w, x, top, s, depth, dpr } = this.g;
        const c = layer(w, depth + 12 * s, dpr);
        c.translate(0, -top + 6 * s);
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
        return c.canvas;
    }
    private shade(c: Drawing) {
        const { x, R, top, depth } = this.g;
        const wash = c.createLinearGradient(x - R, 0, x + R, 0);
        const width = (4 * R) / spans;
        // The printed colors already include the curve of the dome. Only
        // the additional tilt of a fold catches light from the right.
        for (let i = 0; i <= spans; i += 2) {
            const tilt =
                ((this.sag[i + 1] ?? 0) - (this.sag[i - 1] ?? 0)) / width;
            const light = tilt / Math.sqrt(1 + tilt * tilt);
            wash.addColorStop(
                i / spans,
                light > 0
                    ? `rgba(0,4,9,${light * 0.92})`
                    : `rgba(187,218,206,${-light * 0.28})`,
            );
        }
        c.fillStyle = wash;
        c.fillRect(x - R, top - depth, R * 2, depth * 3);
    }
    private sew(c: Drawing) {
        const { s } = this.g;
        c.save();
        c.lineWidth = 0.92 * s;
        c.strokeStyle = "#f9ebc6d6";
        c.stroke(this.seams);
        c.lineWidth = 0.62 * s;
        c.strokeStyle = "#f9ebc642";
        c.setLineDash([2.4 * s, 2.4 * s]);
        c.stroke(this.stitches);
        c.setLineDash([]);
        c.translate(0, -5 * s);
        c.lineWidth = 0.9 * s;
        c.strokeStyle = "#fff0c490";
        c.stroke(this.scallops);
        c.setLineDash([2, 4]);
        c.translate(0, -2.5 * s);
        c.strokeStyle = "#fff0c474";
        c.stroke(this.scallops);
        c.restore();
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
            this.surface(post) + 4 * s,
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
        c.clip(this.shape);
        c.fillStyle = black;
        c.fillRect(0, 0, g.w, floor);
        const colors = night ? moonlight : daylight;
        for (const [i, panel] of this.panels.entries()) {
            c.fillStyle = colors[i] ?? ink;
            c.fill(panel.cloth);
        }
        if (this.moving) {
            this.shade(c);
        }
        c.drawImage(this.grain, 0, top - 6 * s, g.w, g.depth + 12 * s);
        this.sew(c);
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
            drawStars(c, this.stars, s, time);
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
        c.moveTo(cordX, Math.max(rim - 24 * k, this.surface(cordX) + 3 * k));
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

// A six-star F hides among the other figures.
const constellations: [number, number][][] = [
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

function drawStars(c: Drawing, stars: Point[][], s: number, t: number) {
    for (const [j, points] of stars.entries()) {
        for (let i = 1; i < points.length; i++) {
            const left = j === 2 && i === 5 ? 1 : i - 1;
            const start = points[left];
            const end = points[i];
            if (start && end) {
                line(c, start.x, start.y, end.x, end.y, 0.8 * s, "#ffe5a256");
            }
        }
        for (const [k, { x, y }] of points.entries()) {
            const amp = 1 + 0.22 * Math.sin(t * 1.6 + j * 3 + k * 0.8);
            star(c, x, y, amp * s * (k % 2 ? 3.5 : 5.4), "#ffdf95");
        }
    }
}
