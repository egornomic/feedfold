import {
    blue,
    circle,
    clamp,
    type Drawing,
    type Geometry,
    ink,
    line,
    type Point,
    paper,
    polygon,
    tau,
} from "./drawing";

// The little swallow and the paper flock use the same wing beat.
interface PaperBird extends Point {
    vx: number;
    vy: number;
    phase: number;
    z: number;
    delay: number;
    age: number;
    text: string;
}
const duration = 5.8;
export class Birds {
    x: number;
    y: number;
    private heading = Math.PI;
    private flight = 0;
    private flock: PaperBird[] = [];
    constructor(private readonly g: Geometry) {
        this.x = g.x;
        this.y = g.top - 15 * g.s;
    }
    get rainOpacity() {
        return this.flight
            ? clamp(Math.abs(duration / 2 - this.flight) * 0.78 - 1.13)
            : 1;
    }
    release(strips: readonly { x: number; y: number; text: string }[]) {
        if (this.flight > 0) {
            return;
        }
        this.flight = duration;
        this.flock = strips.map(({ x, y, text }, i) => {
            return {
                x,
                y,
                vx: 0,
                vy: -2,
                phase: Math.random() * tau,
                z: Math.random() * 0.54 + 0.5,
                delay: i * 0.025,
                age: 0,
                text,
            };
        });
    }
    private drawBird(c: Drawing, t: number, night: boolean) {
        const { x, y, g } = this,
            s = g.s;
        const airborne = this.flight > 0;
        c.save();
        c.translate(x, y);
        const color = night ? "#f6d884" : ink;
        const beat = Math.cos(11 * t);
        if (airborne) {
            // The local beak points along +x. Follow the tangent through both
            // turns instead of flipping the silhouette halfway through the flight.
            c.rotate(this.heading);
            c.scale(s, s);
            this.wing(c, beat, color, false);
            circle(c, 7, 0, 3.8, color);
            circle(c, 8, -1.2, 0.82, night ? ink : paper);
        } else {
            c.scale(-s, s);
            const look = Math.cos(t * 2.7) + Math.sin(t * 1.52);
            const dip = look > 1.3 ? (look - 1.3) * 0.52 : 0;
            c.rotate(dip);
            line(c, 0, 1, -1, -5, 1.25, color);
            line(c, 3, 1, 1, -5, 1.15, color);
            c.fillStyle = color;
            c.beginPath();
            c.moveTo(7, -14);
            c.bezierCurveTo(14, 0, -6, 0, -10, -6);
            c.lineTo(-27, -3 - 1.7 * Math.sin(t * 2.3));
            c.lineTo(-17, -8);
            c.lineTo(-25, -8);
            c.bezierCurveTo(-15, -9, -14, -17, 2, -16);
            c.closePath();
            c.fill();
            circle(c, 6, -16, 6.35, color);
            polygon(
                c,
                [
                    [10, -18],
                    [18, -16.3],
                    [10, -15],
                ],
                color,
            );
            if (Math.cos(t * 3.91) < 0.982) {
                circle(c, 8, -17.6, 1.03, night ? ink : paper);
            }
            c.beginPath();
            c.moveTo(-14, -8);
            c.quadraticCurveTo(-5, -10, 0, -13);
            c.strokeStyle = night ? ink : "#f9edc9ad";
            c.lineWidth = 0.85;
            c.stroke();
        }
        c.restore();
    }
    private wing(c: Drawing, beat: number, color: string, origami: boolean) {
        const y = 26 * beat;
        if (origami) {
            polygon(
                c,
                [
                    [-14, -3],
                    [-32, 4],
                    [12, 0],
                    [24, -9],
                    [16, 5],
                    [-14, 5],
                ],
                color,
            );
            polygon(
                c,
                [
                    [-8, 2],
                    [-29, y],
                    [6, -8],
                    [13, 0],
                ],
                "#9bb2f4",
            );
            polygon(
                c,
                [
                    [-5, 4],
                    [-14, 0.85 * y - 5],
                    [3, -2],
                ],
                color,
            );
            polygon(
                c,
                [
                    [6, 0],
                    [-13, y - 8],
                    [-1, y * 0.66],
                    [13, 2],
                ],
                "#3156bf",
            );
            line(c, 6, 0, -13, y - 8, 0.95, paper);
        } else {
            c.beginPath();
            c.moveTo(15, 0);
            c.quadraticCurveTo(9, -5, 2, -3);
            c.quadraticCurveTo(-1, y * 0.77, -16, y);
            c.quadraticCurveTo(-7, y * 0.71, -7, -2);
            c.lineTo(-25, -3);
            c.lineTo(-15, 1);
            c.lineTo(-24, 6);
            c.lineTo(-7, 3);
            c.quadraticCurveTo(-16, y * 0.68, -24, y * 0.89);
            c.quadraticCurveTo(-3, y * 0.85, 3, 4);
            c.closePath();
            c.fillStyle = color;
            c.fill();
        }
    }
    draw(c: Drawing, dt: number, t: number, night: boolean) {
        const { g } = this;
        const { w, x, h, s, top } = g;
        if (this.flight > 0 && dt) {
            this.flight = Math.max(0, this.flight - dt);
            const a = 1 - this.flight / duration;
            const arc = Math.sin(a * Math.PI);
            const nextX = x - Math.sin(a * tau) * w * 0.37;
            const nextY =
                top -
                15 * s -
                arc * top * (0.6 - 0.21 * Math.sin(a * tau * 2.4));
            this.heading = Math.atan2(nextY - this.y, nextX - this.x);
            this.x = nextX;
            this.y = nextY;
        }
        this.drawBird(c, t, night);
        for (let i = this.flock.length - 1; i >= 0; i--) {
            const bird = this.flock[i];
            if (!bird) {
                continue;
            }
            bird.age += dt;
            const age = bird.age - bird.delay;
            if (age <= 0) {
                continue;
            }
            if (age > 6.2 || bird.x > w + 70 || bird.y < -50) {
                this.flock.splice(i, 1);
                continue;
            }
            // Steer around the sheltered centre. Close neighbours turn together.
            const rise = clamp(age / 1.1),
                f = bird.phase;
            const speed = (0.26 + 0.2 * bird.z) * w;
            const vx = bird.y > top && bird.x < x ? -47 * s : speed;
            const targetY = h * 0.106 + Math.cos(age * 3 + f) * top * 0.43;
            const vy = clamp((targetY - bird.y) * 1.6, -370, 150) * s;
            bird.vx += (vx - bird.vx) * dt * 2.25;
            bird.vy += (vy - bird.vy) * dt * 4;
            for (const other of this.flock) {
                if (bird === other) {
                    continue;
                }
                const dx = other.x - bird.x,
                    dy = other.y - bird.y;
                const d = dx * dx + dy * dy;
                if (d > 11200 || d < 1) {
                    continue;
                }
                bird.vx +=
                    dt * ((other.vx - bird.vx) * 0.58 + dx * (0.34 - 800 / d));
                bird.vy +=
                    dt * ((other.vy - bird.vy) * 0.45 + dy * (0.44 - 1700 / d));
            }
            bird.x += bird.vx * dt * rise;
            bird.y += bird.vy * dt;
            c.save();
            c.translate(bird.x, bird.y);
            c.rotate(Math.atan2(bird.vy, bird.vx * rise));
            const scale = (0.65 + rise * 0.35) * s * bird.z;
            c.scale(scale, scale);
            if (age < 0.32) {
                const length = 112 * (1 - age / 0.32);
                c.fillStyle = blue;
                c.fillRect(-length, -5, length, 10);
                c.save();
                c.beginPath();
                c.rect(-length, -5, length, 10);
                c.clip();
                c.fillStyle = paper;
                c.font = "9px Georgia";
                c.fillText(bird.text, -length, -1);
                c.restore();
            }
            this.wing(
                c,
                Math.sin(t * 12 + f),
                night ? "#ffcd70" : "#142f87",
                true,
            );
            c.restore();
        }
    }
}
