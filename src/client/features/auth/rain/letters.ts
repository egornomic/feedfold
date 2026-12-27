import type { Umbrella } from "./canopy";
import {
    clamp,
    type Drawing,
    type Geometry,
    ink,
    lerp,
    type Point,
    physicsHz,
    randomStream,
} from "./drawing";
import { type Glyph, inkDepth, stamp } from "./typecase";
import type { Water } from "./water";

const peelTime = 0.16;

interface Imprint extends Point {
    glyph: Glyph;
    size: number;
    alpha: number;
}

interface Launch {
    vx?: number;
    vy?: number;
    angle?: number;
    tilt?: number;
    reverse?: boolean;
    atPool?: boolean;
    load?: number;
}

interface Letter extends Imprint {
    tilt: number;
    reverse: boolean;
    spin: number;
    angle: number;
    vx: number;
    vy: number;
    drag: number;
    radius: number;
    load: number;
    age: number;
    waterY: number;
    phase: "rolling" | "falling" | "sinking";
}

// Loose letters share their momentum when they meet. Sort only the pieces
// on the umbrella, so each piece checks its immediate neighbours.
function separate(row: Letter[], largest: number) {
    row.sort((a, b) => a.x - b.x);
    for (let i = 0; i < row.length; i++) {
        const a = row[i];
        if (!a) {
            continue;
        }
        for (let j = i + 1; j < row.length; j++) {
            const b = row[j];
            if (!b || b.x - a.x > a.radius + largest) {
                break;
            }
            const dx = b.x - a.x,
                dy = b.y - a.y;
            const distance = Math.hypot(dx, dy);
            const reach = a.radius + b.radius;
            if (distance >= reach) {
                continue;
            }
            const nx = distance ? dx / distance : 1,
                ny = distance ? dy / distance : 0;
            const share = b.radius / reach;
            const gap = reach - distance;
            a.x -= nx * gap * share;
            a.y -= ny * gap * share;
            b.x += nx * gap * (1 - share);
            b.y += ny * gap * (1 - share);
            const speed = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
            if (speed > 0) {
                const impulse = speed * 1.48;
                a.vx -= nx * impulse * share;
                a.vy -= ny * impulse * share;
                b.vx += nx * impulse * (1 - share);
                b.vy += ny * impulse * (1 - share);
            }
        }
    }
}

export class Letters {
    private readonly random = randomStream(1877);
    private readonly loose: Letter[] = [];
    private readonly rolling: Letter[] = [];
    constructor(
        private readonly g: Geometry,
        private readonly water: Water,
    ) {}

    clear() {
        this.loose.length = this.rolling.length = 0;
    }

    release(imprint: Imprint, launch: Launch = {}) {
        const { s } = this.g;
        const { glyph, size } = imprint;
        const diameter =
            (glyph.left + glyph.right + glyph.above + glyph.below) * 0.5;
        this.loose.push({
            radius: size * clamp(diameter, 0.44, 0.92) * 0.53,
            ...imprint,
            reverse: launch.reverse ?? false,
            tilt: launch.tilt ?? 0,
            age: 0,
            angle: launch.angle ?? 0,
            spin: 0,
            vx: launch.vx ?? 0,
            vy: launch.vy ?? 82 * s,
            drag: 0,
            load: launch.load ?? 0.1,
            waterY: this.g.floor + (6 + this.random() * 14) * s,
            phase: launch.atPool ? "falling" : "rolling",
        });
    }

    private contact(a: Letter, roof: Umbrella, dt: number) {
        const slope = roof.slope(a.x, a.size);
        const shear = a.tilt * (1 - clamp(a.age / peelTime));
        const depth = inkDepth(a.glyph, a.size, slope, a.angle, shear);
        const overlap = a.y + depth - roof.surface(a.x);
        if (overlap < 0) {
            return;
        }

        // Resolve along the local normal (slope, -1), in the moving frame
        // of the cloth. Gravity along the tangent supplies the downhill roll.
        const norm = 1 + slope * slope;
        a.x += (slope * overlap) / norm;
        a.y -= overlap / norm;
        const inward = a.vy - a.vx * slope - roof.speedAt(a.x);
        if (inward <= 0) {
            return;
        }
        const bounce = 0.66 * clamp((inward / this.g.s - 34) / 64);
        const impulse = ((1 + bounce) * inward) / norm;
        a.vx += slope * impulse;
        a.vy -= impulse;
        if (a.load) {
            roof.press(a.x, impulse * a.load);
            a.load = 0;
        }
        const roll = clamp(a.vx / (a.size * 0.56), -18, 18);
        a.spin = lerp(a.spin, roll, bounce ? 0.42 : 1 - Math.exp(-dt * 9));
    }

    private advance(a: Letter, dt: number) {
        const { s } = this.g;
        a.age += dt;
        a.angle += a.spin * dt;
        if (a.phase === "sinking") {
            a.y += dt * 31 * s;
            a.x += dt * (a.vx * 0.1 + Math.cos(a.age * 23) * 24 * s);
            return;
        }
        const rolling = a.phase === "rolling";
        a.vx *= Math.exp(-dt * (rolling ? 0.35 : a.drag));
        a.vy += (rolling ? 1280 : 850) * s * dt;
        a.x += a.vx * dt;
        a.y += a.vy * dt;
        if (!rolling && a.y >= a.waterY) {
            a.phase = "sinking";
            a.age = 0;
            a.y = a.waterY;
            this.water.impact(a.x, a.y, clamp(a.size / (16 * s), 0.38, 0.95));
        }
    }

    private move(dt: number, roof: Umbrella) {
        const { x, R, w } = this.g;
        const row = this.rolling;
        row.length = 0;
        let largest = 0;
        for (const a of this.loose) {
            this.advance(a, dt);
            if (a.phase === "rolling") {
                row.push(a);
                largest = Math.max(largest, a.radius);
            }
        }
        separate(row, largest);
        for (const a of row) {
            this.contact(a, roof, dt);
            if (Math.abs(x - a.x) >= R) {
                a.phase = "falling";
                // Keep the velocity at the hem. Air resistance gradually
                // turns the tumbling paper down over the open water.
                const space = Math.max(
                    1,
                    Math.min(a.x, w - a.x) - this.g.sideWidth - a.size * 0.28,
                );
                a.drag =
                    Math.abs(a.vx) / (space * (0.18 + this.random() * 0.78));
            }
        }
    }

    tick(dt: number, roof: Umbrella) {
        const steps = Math.ceil(dt * physicsHz);
        for (let i = 0; i < steps; i++) {
            this.move(dt / steps, roof);
        }
    }

    paint(c: Drawing, night: boolean, opacity: number) {
        let live = 0;
        const { s } = this.g;
        for (const a of this.loose) {
            const sinking = a.phase === "sinking";
            const depth = sinking ? a.age / 0.44 : 0;
            if (depth >= 1) {
                continue;
            }
            this.loose[live++] = a;
            const alpha = opacity * a.alpha * (1 - depth) ** 2;
            const distance = a.waterY - a.y;
            const peel = sinking ? 1 : clamp(a.age / peelTime);
            const size = a.size;
            if (a.phase === "falling" && distance < 42 * s) {
                c.save();
                c.translate(a.x, a.waterY + distance * 0.52);
                c.scale(1, -0.52);
                c.rotate(a.angle);
                c.globalAlpha = alpha * 0.36 * (1 - distance / (42 * s));
                stamp(c, a.glyph, night ? 2 : 0, size, 0, 0);
                c.restore();
            }
            c.save();
            c.translate(a.x, a.y);
            if (peel < 1) {
                c.transform(1, 0, a.tilt * (1 - peel), 1, 0, 0);
            }
            c.rotate(a.angle);
            c.globalAlpha = alpha;
            if (sinking) {
                c.scale(1 + depth * 0.3, 1 - depth * 0.77);
            }
            stamp(c, a.glyph, night ? 2 : 0, size, 0, 0);
            if (a.reverse && !night && peel < 1) {
                // Peel the black backing off the reversed type from one side.
                const width = size * a.glyph.advance;
                c.beginPath();
                c.rect(
                    -width / 2,
                    -size * 0.57,
                    width * (1 - peel),
                    size * 1.14,
                );
                c.fillStyle = ink;
                c.fill();
                c.clip();
                stamp(c, a.glyph, 1, size, 0, 0);
            }
            c.restore();
        }
        this.loose.length = live;
    }
}
