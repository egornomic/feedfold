import type { Umbrella } from "./canopy";
import {
    clamp,
    type Drawing,
    type Geometry,
    lerp,
    type Point,
    tau,
} from "./drawing";
import { type Glyph, inkDepth, stamp, typeface } from "./glyphs";
import { interruptions } from "./interruptions";
import type { Letters } from "./letters";
import {
    type InkFilter,
    type Papers,
    type PrintLayer,
    printOpacity,
    windCarry,
} from "./papers";
import type { Poster } from "./poster";

const randomSpin = () =>
    (Math.random() < 0.5 ? -1 : 1) * (0.9 + Math.random() * 2.2);

type Particle = Point & {
    background: boolean;
    layer: PrintLayer | null;
    size: number;
    speed: number;
    glyph: Glyph;
    age: number;
    angle: number;
    spin: number;
    vx: number;
};

// Single letters drift independently of the headlines. The canopy and
// the pool take over their motion at the first contact.
export class Dust {
    private readonly particles: Particle[] = [];
    private active: Particle[] = [];

    constructor(
        private readonly g: Geometry,
        private readonly papers: Papers,
        private readonly sky: Poster,
        private readonly random: () => number,
    ) {
        const { w, x, R, s } = g;
        const chars = interruptions.join("").replaceAll(" ", "");
        const count = Math.round(clamp(w / (s * 16), 32, 140));
        for (let i = 0; i < count; i++) {
            // Spread even a partial set of unread stories across the sky.
            const px = ((i * 0.618 + this.random() / count) % 1) * w;
            const end = Math.abs(px - x) < R ? g.heightAt(px) : g.floor;
            const depth = this.random();
            const glyph = typeface(false, true).get(
                chars.charAt(Math.floor(this.random() * chars.length)),
            );
            if (!glyph) {
                continue;
            }
            this.particles.push({
                background: i % 3 !== 0,
                layer: null,
                x: px,
                y: lerp(sky.night ? 0 : papers.bottom(px), end, this.random()),
                glyph,
                size: (9 + depth * 7) * s * 0.75,
                age: 1,
                angle: Math.random() * tau,
                spin: randomSpin(),
                vx: 0,
                speed: (64 + depth * 92) * s,
            });
        }
    }

    uncoverPapers() {
        for (const particle of this.particles) {
            if (
                !particle.background &&
                particle.y < this.papers.bottom(particle.x)
            ) {
                particle.y = -1;
            }
        }
    }

    setDensity(unreadFraction: number) {
        this.active = this.particles.slice(
            0,
            Math.round(this.particles.length * unreadFraction),
        );
    }

    private opacity(size: number) {
        return ((this.sky.night ? 0.31 : 0.43) * size) / (12 * this.g.s);
    }

    move(dt: number, lean: number, roof: Umbrella, letters: Letters) {
        const { w, x, R, floor, s } = this.g;
        for (const particle of this.active) {
            if (particle.y < 0 && !this.sky.night && !particle.background) {
                const letter = this.papers.pluck();
                if (!letter) {
                    continue;
                }
                Object.assign(particle, letter);
                particle.age = 0;
            }
            particle.age = clamp(particle.age + dt / 0.55);
            // The ink starts at the angle of its printed row. Build up
            // spin as the letter pulls away and carry it into the landing.
            const free = clamp(particle.age * 1.65);
            const spin = particle.spin * free;
            const carry = particle.layer ? particle.vx * windCarry : 0;
            const vx = lerp(
                particle.vx,
                carry + lean * particle.speed * 0.5,
                particle.age,
            );
            const vy = particle.speed * free;
            particle.angle += spin * dt;
            particle.y += vy * dt;
            particle.x += vx * dt;
            const under = Math.abs(particle.x - x) < R;
            const end = under ? roof.surface(particle.x) : floor;
            const size = particle.size;
            const slope = under ? roof.slope(particle.x, size) : 0;
            const contact =
                end - inkDepth(particle.glyph, size, slope, particle.angle, 0);
            const inside = particle.x >= 0 && particle.x <= w;
            if (inside && particle.y < contact) {
                continue;
            }
            if (inside && particle.y - end < 18 * s) {
                letters.release(
                    {
                        glyph: particle.glyph,
                        x: particle.x,
                        y: contact,
                        size,
                        alpha: this.opacity(size),
                        angle: particle.angle,
                        spin,
                        vx,
                        vy,
                    },
                    !under,
                );
            }
            particle.x = this.random() * w;
            particle.y = -this.random() * 120 * s;
            particle.layer = null;
            particle.spin = randomSpin();
        }
    }

    draw(c: Drawing, opacity: number, includes: InkFilter) {
        for (const particle of this.active) {
            if (particle.y < 0 || !includes(particle.layer)) {
                continue;
            }
            c.globalAlpha =
                opacity *
                lerp(
                    particle.layer?.opacity ?? printOpacity,
                    this.opacity(particle.size),
                    particle.age,
                );
            c.save();
            c.translate(particle.x, particle.y);
            c.rotate(particle.angle);
            stamp(c, particle.glyph, this.sky.night ? 2 : 0, particle.size);
            c.restore();
        }
    }
}
