import {
    clamp,
    context,
    type Drawing,
    type Geometry,
    ink,
    lerp,
    line,
    type Point,
    paper,
    polygon,
} from "./drawing";
import type { Rain } from "./rain";
import { stamp } from "./typecase";

type Clipping = ReturnType<Rain["lift"]>;

const launchDelay = 0.1;
const gatherTime = 0.16;
const foldTime = 0.24;
const unfoldTime = 0.46;
const turn = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(t));

// The clipping, dart and open page share a spine. The two outside corners
// meet at the nose, then separate as the printed side turns towards us.
export class Delivery {
    private age = 0;
    private readonly duration: number;
    private readonly side: number;
    private readonly launchAngle: number;
    private readonly span: number;
    private readonly launch: Point;
    private readonly target: Point;
    private readonly canvas = document.createElement("canvas");
    private readonly c: Drawing;
    private sheet: HTMLElement | null = null;
    private readonly width: number;
    private height = 0;
    landed = false;

    constructor(
        root: HTMLElement,
        private readonly copy: HTMLElement,
        private readonly g: Geometry,
        private readonly strip: Clipping,
        grabY: number,
    ) {
        const box = copy.getBoundingClientRect();
        const scene = root.getBoundingClientRect();
        this.width = box.width / 2 + 8;
        this.target = {
            x: box.left - scene.left + box.width / 2,
            y: box.top - scene.top + box.height / 2,
        };
        this.span = clamp(82 * g.s, 58, 120);
        this.side = strip.x < this.target.x ? 1 : -1;
        // Reflect the heading into the flight frame without adding a full
        // turn when a left-first strip points up the page.
        this.launchAngle = Math.atan2(
            Math.sin(strip.angle),
            this.side * Math.cos(strip.angle),
        );
        // Gather at the point that was pressed. Leave room to turn inwards
        // before rotating a long strip at the very edge of the screen.
        const margin = this.span * 0.9;
        this.launch = {
            x: clamp(
                strip.x + strip.tilt * (grabY - strip.y),
                margin,
                g.w - margin,
            ),
            y: clamp(grabY, margin, g.h - margin),
        };
        const distance = Math.hypot(
            this.launch.x - this.target.x,
            this.launch.y - this.target.y,
        );
        this.duration = 0.55 + clamp(distance / g.s / 3800, 0, 0.26);
        // Only this piece of paper needs to fly over the reader and the cover.
        const side = Math.ceil(Math.max(strip.length + 36, this.span * 1.6));
        this.c = this.resize(side, side);
        this.canvas.ariaHidden = "true";
        copy.style.pointerEvents = "none";
        root.append(this.canvas);
    }

    private resize(w: number, h: number) {
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        return context(this.canvas, w, h, this.g.dpr);
    }

    get page() {
        return this.strip.story;
    }

    // The story only counts as read when its plane reaches the page.
    receive(sheet: HTMLElement) {
        this.sheet = sheet;
        sheet.style.clipPath = "inset(50% 0)";
        this.copy.style.opacity = "";
    }

    dispose() {
        this.canvas.remove();
        this.copy.style.opacity = "";
        this.copy.style.pointerEvents = "";
        if (this.sheet) {
            this.sheet.style.clipPath = "";
            this.sheet.style.transform = "";
        }
    }

    draw(dt: number, read: (page: number) => void) {
        this.age += dt;
        const flight = this.age - launchDelay;
        const travel = flight / this.duration;
        const open = (flight - this.duration) / unfoldTime;
        if (open >= 1 && this.sheet) {
            return true;
        }
        if (!this.landed) {
            this.copy.style.opacity = String(1 - turn((travel - 0.32) / 0.46));
            if (travel >= 1) {
                this.landed = true;
                read(this.page);
            }
        }
        const { c, sheet } = this;
        if (open > 0 && sheet && !this.height) {
            // Resize only on the frame that paints the new surface. Resizing
            // when React commits would clear the plane for a frame.
            this.height = sheet.getBoundingClientRect().height / 2 + 5;
            this.resize(this.width * 2 + 6, this.height * 2 + 6);
        }
        const { width, height } = this.canvas;
        c.clearRect(0, 0, width, height);
        c.save();
        c.translate(width / this.g.dpr / 2, height / this.g.dpr / 2);
        const progress = turn(travel);
        this.fly(progress);
        this.fold(sheet ? clamp(open) : 0, Math.sin(progress * Math.PI * 2));
        c.restore();
        return false;
    }

    // A cubic arc lifts the nose clear of the type and flattens out at
    // the page. Steer along the tangent, including on right-to-left trips.
    private fly(t: number) {
        const { strip, launch, target, side, span, c } = this;
        const u = 1 - t;
        const dx = (target.x - launch.x) * side;
        const dy = target.y - launch.y;
        const reach = Math.max(span * 1.2, dx * 0.32);
        const rise = Math.min(launch.y - span * 0.7, dx * 0.36);
        const gather = turn(this.age / gatherTime);
        const x =
            lerp(strip.x, launch.x, gather) +
            side * (dx * t * t * (3 - 2 * t) + 3 * reach * u * t * (u - t));
        const y =
            lerp(strip.y, launch.y, gather) +
            dy * t * t * (3 - 2 * t) -
            3 * rise * t * u * u;
        const heading = Math.atan2(
            2 * dy * t * u - rise * u * (1 - 3 * t),
            2 * dx * t * u + reach * (1 - 6 * t * u),
        );
        this.canvas.style.transform = `translate(${x}px,${y}px) translate(-50%,-50%)`;
        c.transform(1, 0, strip.tilt * (1 - gather), 1, 0, 0);
        c.scale(side, 1);
        c.rotate(
            lerp(
                this.launchAngle,
                heading,
                turn((this.age - 0.05) / (foldTime - 0.05)),
            ),
        );
    }

    private fold(open: number, bank: number) {
        const { c, strip, span, sheet } = this;
        const narrow = lerp(strip.length, span, turn(this.age / gatherTime));
        const w = lerp(narrow / 2, this.width, turn(open / 0.67));
        const depth = turn(this.age / foldTime);
        const fold = depth * (1 - turn(open / 0.54));
        const h = lerp(strip.size * 0.57, span * 0.34, depth);
        const ridge = w * (-1 + 0.52 * fold);
        const keel = h * 0.7 * fold;
        const up = turn((open - 0.13) / 0.78);
        const down = turn((open - 0.22) / 0.78);
        const scale = w / this.width;
        const top = up * this.height * scale;
        const bottom = down * this.height * scale;
        if (sheet && up) {
            sheet.style.transform = `scale(${scale})`;
            sheet.style.clipPath = `inset(${(1 - up) * this.height - 5}px -8px ${(1 - down) * this.height - 5}px)`;
        }

        // The narrow underside of the spine tucks under the nearer wing.
        polygon(
            c,
            [
                [ridge, bottom],
                [w, bottom],
                [ridge, bottom + keel],
            ],
            "#0a246a",
        );
        const far = h * (1 + fold * (0.18 + bank * 0.22)) * (1 - up);
        const near = h * (1 - fold * (0.04 + bank * 0.22)) * (1 - down);
        c.save();
        c.translate(0, -top);
        c.scale(1, -1);
        this.wing(w, far, fold, ridge, 0, open);
        c.restore();
        c.save();
        c.translate(0, bottom);
        this.wing(
            w,
            near,
            fold,
            ridge + w * 0.33 * fold,
            keel * 0.33,
            open,
            depth,
        );
        c.restore();

        if (open < 0.24) {
            // Keep the original ink, even where an end is still in the cloud.
            const slope = Math.atan2(far * fold, 2 * w);
            const size = strip.size * (1 - 0.52 * depth);
            c.save();
            c.beginPath();
            c.moveTo(-w, -top - far);
            c.lineTo(w, -top - far * (1 - fold));
            c.lineTo(w, near * (1 - fold));
            c.lineTo(ridge, near * (1 - fold));
            c.closePath();
            c.clip();
            c.globalAlpha = 1 - turn(open / 0.24);
            c.translate(-w, -far * 0.82 * fold);
            c.rotate(slope);
            c.scale(1, this.side);
            for (const { glyph, x } of strip.type) {
                stamp(
                    c,
                    glyph,
                    strip.night ? 0 : 1,
                    size,
                    w + x * (1 - 0.52 * depth),
                    0,
                );
            }
            c.restore();
        }
    }

    private wing(
        w: number,
        h: number,
        fold: number,
        root: number,
        inset: number,
        open: number,
        shade = 0,
    ) {
        const { c } = this;
        const tip = h * (1 - fold);
        c.beginPath();
        c.moveTo(root, inset);
        c.lineTo(-w, h);
        c.lineTo(w, tip);
        c.lineTo(w, 0);
        c.closePath();
        c.fillStyle = this.strip.color;
        c.fill();
        if (shade) {
            c.globalAlpha = shade;
            c.fillStyle = "#4877e6";
            c.fill();
            c.globalAlpha = 1;
        }
        c.clip();
        // The reverse of each wing is newsprint. A diagonal crease sweeps
        // towards the outside edge, exposing the actual article between them.
        if (open > 0) {
            const peel = turn(open / 0.46);
            const a = h * (1.7 * peel - 0.7);
            const b = h * (1.7 * peel);
            c.beginPath();
            c.moveTo(-w, a);
            c.lineTo(w, b);
            c.lineTo(w, 0);
            c.lineTo(-w, 0);
            c.closePath();
            const crease = c.createLinearGradient(0, 0, 0, h);
            crease.addColorStop(0, "#8f8c7c");
            crease.addColorStop(0.25, "#dedac5");
            crease.addColorStop(0.87, paper);
            crease.addColorStop(1, "#fffdf2");
            c.fillStyle = crease;
            c.fill();
            c.clip();
            line(c, -w, a, w, b, 1, paper);
            c.globalAlpha = 0.33 * (1 - turn((open - 0.44) / 0.48));
            c.fillStyle = ink;
            for (let i = 0; i < 5; i++) {
                const x = w * (i * 0.4 - 0.98);
                for (let j = 0; j < 5; j++) {
                    const y = h * (0.25 + 0.12 * j);
                    c.fillRect(x, y, (j === 4 ? 0.21 : 0.36) * w, h * 0.045);
                }
            }
        }
        c.globalAlpha = fold;
        line(c, root, inset, w, 0, 1.65, paper);
        line(c, -w, h, w, tip, 1.4, paper);
    }
}
