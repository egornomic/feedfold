import {
    clamp,
    context,
    type Drawing,
    type Geometry,
    lerp,
    line,
    type Point,
    paper,
    polygon,
} from "./drawing";
import type { Rain } from "./rain";
import { stamp } from "./typecase";

type Clipping = ReturnType<Rain["lift"]>;
type Vertex = [number, number];

const launchDelay = 0.1;
const gatherTime = 0.16;
const foldTime = 0.24;
const unfoldTime = 0.7;
const settleTime = 0.16;
const wingsFlat = 0.54;
const turn = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(t));

// A dart folds the corners at 45°, then bisects those folds at 22.5°.
const crease = Math.tan(Math.PI / 8);

function wing(w: number, h: number, root: Vertex, flat: number, open: number) {
    const lift = turn((open - 0.13) / (wingsFlat - 0.13));
    const corner = turn((open - wingsFlat) / 0.32);
    const x = w * (1 - 2 * crease);
    const tail: Vertex = [-w, h];
    // The wing swings about the tail-to-nose diagonal. Its tip then
    // becomes the hinge for the last folded corner.
    const tip: Vertex = [
        lerp(root[0], lerp(-x, x, lift), flat),
        root[1] + h * lift,
    ];
    const point: Vertex = [lerp(x, w, corner), h * corner];
    // A flap adds to the silhouette only after it passes edge-on.
    const edge = [tail];
    if (lift > 0.5) {
        edge.push(tip);
    }
    if (corner > 0.5) {
        edge.push(point);
    }
    return { tail, tip, point, lift, corner, edge };
}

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
    private readonly initialOpacity: number;
    private outgoing: { canvas: HTMLCanvasElement; opacity: number } | null =
        null;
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
        previous: Delivery | null,
    ) {
        // A second catch takes over from the frame on screen. Keep the
        // old paper just long enough to fade as the new strip gathers.
        this.initialOpacity = Number(copy.style.opacity || 1);
        if (previous) {
            previous.outgoing?.canvas.remove();
            this.outgoing = {
                canvas: previous.canvas,
                opacity: Number(previous.canvas.style.opacity || 1),
            };
        }
        const box = copy.getBoundingClientRect();
        const scene = root.getBoundingClientRect();
        this.width = box.width / 2 + (g.portrait ? 10 : 16);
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
        // The plane flew above the cover. Put the paper under the live ink.
        this.copy.before(this.canvas);
    }

    dispose() {
        this.outgoing?.canvas.remove();
        this.canvas.remove();
        this.copy.style.opacity = "";
        this.copy.style.pointerEvents = "";
    }

    draw(dt: number, read: (page: number) => void) {
        this.age += dt;
        if (this.outgoing) {
            const { canvas, opacity } = this.outgoing;
            canvas.style.opacity = String(
                opacity * (1 - turn(this.age / gatherTime)),
            );
            if (this.age >= gatherTime) {
                canvas.remove();
                this.outgoing = null;
            }
        }
        const flight = this.age - launchDelay;
        const travel = flight / this.duration;
        const arrival = flight - this.duration;
        if (arrival >= unfoldTime && this.sheet) {
            // Print the whole article once both corners are down. Keep
            // the ink still as the crease shadows soften underneath it.
            const settle = (arrival - unfoldTime) / settleTime;
            this.copy.style.opacity = String(turn(settle));
            this.canvas.style.opacity = String(1 - turn(settle - 0.5));
            if (settle >= 0.5) {
                this.copy.style.pointerEvents = "";
            }
            return settle >= 1.5;
        }
        if (!this.landed) {
            this.copy.style.opacity = String(
                this.initialOpacity * (1 - turn((travel - 0.32) / 0.46)),
            );
            if (travel >= 1) {
                this.landed = true;
                read(this.page);
            }
        }
        const { c, sheet } = this;
        const open = sheet ? clamp(arrival / unfoldTime) : 0;
        if (open > 0 && sheet && !this.height) {
            // Resize only on the frame that paints the new surface. Resizing
            // when React commits would clear the plane for a frame.
            this.height = sheet.getBoundingClientRect().height / 2 + 14;
            this.resize(this.width * 2 + 48, this.height * 2 + 48);
        }
        const { width, height } = this.canvas;
        c.clearRect(0, 0, width, height);
        c.save();
        c.translate(width / this.g.dpr / 2, height / this.g.dpr / 2);
        const progress = turn(travel);
        this.fly(progress);
        this.fold(open, Math.sin(progress * Math.PI * 2));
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
        const spread = turn(open / wingsFlat);
        const flat = turn(open / 0.32);
        const w = lerp(narrow / 2, this.width, spread);
        const depth = turn(this.age / foldTime);
        const h = lerp(strip.size * 0.57, span * 0.34, depth);
        const ridge = w * (-1 + 0.52 * depth);
        const keel = h * 0.7 * depth * (1 - flat);
        const top = lerp(
            h * (1 + depth * (0.18 + bank * 0.22)),
            this.height,
            spread,
        );
        const bottom = lerp(
            h * (1 - depth * (0.04 + bank * 0.22)),
            this.height,
            spread,
        );
        const nose: Vertex = [w, 0];
        const back: Vertex = [lerp(ridge, -w, flat), 0];
        const far = wing(w, -top, [ridge, 0], flat, open);
        const near = wing(
            w,
            bottom,
            [ridge + w * 0.33 * depth, keel * 0.33],
            flat,
            open - 0.08,
        );

        if (sheet && open > 0) {
            const outline = [back, ...far.edge, nose, ...near.edge.reverse()];
            c.globalAlpha = flat;
            this.paper(outline, top, bottom);
            c.globalAlpha = 1;
        }

        // The narrow underside of the spine tucks under the nearer wing.
        polygon(
            c,
            [back, nose, [back[0], keel]],
            strip.night ? "#ae6424" : "#0a246a",
        );
        for (const { tail, lift, tip, corner, point } of [far, near]) {
            const edge: Vertex = [w, tail[1] * (1 - depth)];
            this.face([tip, tail, edge, nose], tail[1], depth, lift);
            if (lift < 0.5) {
                c.globalAlpha = depth;
                line(c, ...tip, ...nose, 1.4, paper);
                line(c, ...tail, ...edge, 1, paper);
            }
            if (open > 0) {
                c.globalAlpha = flat;
                line(c, ...tail, ...nose, 1, "#7a634e55");
                this.face([point, nose, tip], tail[1], flat, corner);
                c.globalAlpha = lift;
                line(c, ...tip, ...nose, 1, "#7a634e66");
            }
            c.globalAlpha = 1;
        }

        if (flat < 1) {
            // Keep the original ink, even where an end is still in the cloud.
            const slope = Math.atan2(top * depth, 2 * w);
            const size = strip.size * (1 - 0.52 * depth);
            c.save();
            c.beginPath();
            c.moveTo(-w, -top);
            c.lineTo(w, -top * (1 - depth));
            c.lineTo(w, bottom * (1 - depth));
            c.lineTo(ridge, bottom * (1 - depth));
            c.closePath();
            c.clip();
            c.globalAlpha = 1 - flat;
            c.translate(-w, -top * 0.82 * depth);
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

    private face(points: Vertex[], h: number, fold: number, lift: number) {
        const { c, strip } = this;
        if (lift >= 0.5) {
            // The reverse is already part of the sheet. Only its shade
            // changes as the paper lowers onto the page.
            c.globalAlpha = 1 - lift;
            polygon(c, points, h < 0 ? "#fffef5" : "#55401e");
            return;
        }
        c.save();
        if (lift > 0) {
            c.shadowColor = "#30211480";
            c.shadowBlur = 12 * lift;
            c.shadowOffsetY = 8 * lift;
        }
        polygon(c, points, strip.color);
        c.restore();
        const shade = c.createLinearGradient(0, 0, 0, h);
        shade.addColorStop(0, h > 0 ? "#fff9e854" : "#111c3f54");
        shade.addColorStop(1, h > 0 ? "#111c3f22" : "#fff9e833");
        c.globalAlpha = fold;
        c.fillStyle = shade;
        c.fill();
    }

    private paper(outline: Vertex[], top: number, bottom: number) {
        const { c } = this;
        c.save();
        c.shadowColor = "#34230655";
        c.shadowOffsetY = 4;
        c.shadowBlur = 12;
        polygon(c, outline, paper);
        c.restore();
        const shade = c.createLinearGradient(0, -top, 0, bottom);
        const spine = top / (top + bottom);
        shade.addColorStop(0, "#fffeef66");
        shade.addColorStop(spine - 0.03, "#62462512");
        shade.addColorStop(spine, "#4e36162a");
        shade.addColorStop(spine + 0.005, "#fffef099");
        shade.addColorStop(1, "#9a733216");
        c.fillStyle = shade;
        c.fill();
        c.strokeStyle = "#705c3944";
        c.stroke();
    }
}
