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
const fadeAt = 0.32;
const unfoldAt = 0.64;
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

type Wing = ReturnType<typeof wing>;

// Keep the browser's line breaks and glyphs on each face of the paper.
function printSheet(sheet: HTMLElement, w: number, side: number) {
    // Skip the normal page-turn animation, including on an interrupted fold.
    sheet.querySelector(".rain-sheet > div")?.setAttribute("data-printed", "");
    const box = sheet.getBoundingClientRect();
    const height = box.height / 2 + 14;
    const ink = document.createElement("div");
    ink.className = "rain-print";
    ink.inert = true;
    ink.style.height = `${box.height}px`;
    function clip(points: Vertex[]) {
        const coords = points.map(
            ([x, y]) => `${box.width / 2 + side * x}px ${box.height / 2 + y}px`,
        );
        return `polygon(${coords.join(",")})`;
    }

    // The nose is the common origin. Reflect both triangles for a flight
    // from the right so the letters always read forward.
    function triangle(x: number, [a, b]: Vertex, [u, v]: Vertex) {
        return new DOMMatrix([
            side * (a - x),
            b,
            side * (u - x),
            v,
            side * x,
            0,
        ]);
    }

    function panel(a: Vertex, b: Vertex) {
        const face = document.createElement("div");
        face.className = sheet.className;
        for (const child of sheet.children) {
            face.append(child.cloneNode(true));
        }
        face.style.clipPath = clip([[w, 0], a, b]);
        const from = triangle(w, a, b).inverse();
        ink.append(face);
        return (x: number, p: Vertex, q: Vertex, visible = true) => {
            face.hidden = !visible;
            if (visible) {
                face.style.transform = triangle(x, p, q)
                    .multiply(from)
                    .toString();
            }
        };
    }

    function half(height: number) {
        const { tail, tip, point } = wing(w, height, [-w, 0], 1, 1);
        const center = panel([-w, 0], tail);
        const flap = panel(tail, tip);
        const corner = panel(tip, point);
        return (x: number, back: Vertex, part: Wing) => {
            center(x, back, part.tail);
            flap(x, part.tail, part.tip, part.lift > 0.5);
            corner(x, part.tip, part.point, part.corner > 0.5);
        };
    }
    const upper = half(-height);
    const lower = half(height);
    return {
        ink,
        height,
        draw(nose: Vertex, back: Vertex, keel: Vertex, far: Wing, near: Wing) {
            // Folded backs still cover the type between each tip and the nose.
            ink.style.clipPath = clip([
                back,
                far.tail,
                far.tip,
                far.point,
                nose,
                near.point,
                near.tip,
                near.tail,
                keel,
            ]);
            upper(nose[0], back, far);
            lower(nose[0], keel, near);
        },
    };
}

// The clipping, dart and open page share a spine. The two outside corners
// meet at the nose, then separate as the printed side turns towards us.
export class Delivery {
    private age = 0;
    private readonly duration: number;
    private readonly side: number;
    private readonly launchAngle: number;
    private readonly span: number;
    private readonly arrivalSpan: number;
    private readonly launch: Point;
    private readonly target: Point;
    private readonly canvas = document.createElement("canvas");
    private readonly c: Drawing;
    private readonly initialOpacity: number;
    private outgoing: { element: HTMLElement; opacity: number }[] = [];
    private print: ReturnType<typeof printSheet> | null = null;
    private readonly width: number;
    private height = 0;
    opening = false;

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
            previous.clearOutgoing();
            this.outgoing.push({
                element: previous.canvas,
                opacity: Number(previous.canvas.style.opacity || 1),
            });
            if (previous.print) {
                this.outgoing.push({ element: previous.print.ink, opacity: 1 });
            }
        }
        const box = copy.getBoundingClientRect();
        const scene = root.getBoundingClientRect();
        this.width = box.width / 2 + (g.portrait ? 10 : 16);
        this.target = {
            x: box.left - scene.left + box.width / 2,
            y: box.top - scene.top + box.height / 2,
        };
        this.span = clamp(82 * g.s, 58, 120);
        this.arrivalSpan = Math.min(this.width * 1.4, this.span * 4);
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
        this.c = this.resize(strip.length, strip.length);
        this.canvas.ariaHidden = "true";
        copy.style.pointerEvents = "none";
        root.append(this.canvas);
    }

    private resize(width: number, height: number) {
        // A banking wing can reach past the edges of the flat article.
        // Keep room for it and the shadow on both drawing surfaces.
        const extent = this.arrivalSpan * 1.1;
        const w = Math.max(width, extent) + 48;
        const h = Math.max(height, extent) + 48;
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        return context(this.canvas, w, h, this.g.dpr);
    }

    get page() {
        return this.strip.story;
    }

    receive(sheet: HTMLElement) {
        this.print = printSheet(sheet, this.width, this.side);
    }

    private clearOutgoing() {
        for (const { element } of this.outgoing) {
            element.remove();
        }
        this.outgoing = [];
    }

    dispose() {
        this.clearOutgoing();
        this.print?.ink.remove();
        this.canvas.remove();
        this.copy.style.opacity = "";
        this.copy.style.pointerEvents = "";
    }

    draw(dt: number, read: (page: number) => void) {
        this.age += dt;
        for (const { element, opacity } of this.outgoing) {
            element.style.opacity = String(
                opacity * (1 - turn(this.age / gatherTime)),
            );
        }
        if (this.outgoing.length && this.age >= gatherTime) {
            this.clearOutgoing();
        }
        const flight = this.age - launchDelay;
        const travel = flight / this.duration;
        const unfolding = flight - this.duration * unfoldAt;
        if (unfolding >= unfoldTime && this.height) {
            // Only the shadows lift away from the printed page.
            const settle = (unfolding - unfoldTime) / settleTime;
            this.canvas.style.opacity = String(1 - turn(settle));
            return settle >= 1;
        }
        if (!this.opening) {
            const fade = turn((travel - fadeAt) / (unfoldAt - fadeAt));
            this.copy.style.opacity = String(this.initialOpacity * (1 - fade));
            if (unfolding >= 0) {
                this.opening = true;
                read(this.page);
            }
        }
        const { c, print } = this;
        const open = print || this.height ? clamp(unfolding / unfoldTime) : 0;
        if (open > 0 && print && !this.height) {
            // Resize only on the frame that paints the new surface. Resizing
            // when React commits would clear the plane for a frame.
            this.height = print.height;
            this.resize(this.width * 2, this.height * 2);
            this.canvas.after(print.ink);
        }
        const { width, height } = this.canvas;
        c.clearRect(0, 0, width, height);
        c.save();
        c.translate(width / this.g.dpr / 2, height / this.g.dpr / 2);
        const progress = turn(travel);
        const bank = this.fly(progress);
        this.fold(open, progress, bank);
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
        const angle = lerp(
            this.launchAngle,
            heading,
            turn((this.age - 0.05) / (foldTime - 0.05)),
        );

        // Bank into the bend. Project the arc's acceleration across the
        // wings, then let the paper level out as the flight slows.
        const ax = (dx - 3 * reach) * (1 - 2 * t);
        const ay = dy * (1 - 2 * t) + rise * (2 - 3 * t);
        const across = ay * Math.cos(heading) - ax * Math.sin(heading);
        const roll = Math.atan2(2 * t * u * across, reach);

        // The sheet starts opening in flight. Move its ink and paper together.
        const skew = Math.atan(strip.tilt * (1 - gather));
        const pose = `translate(${x}px,${y}px) translate(-50%,-50%) skewX(${skew}rad) rotate(${side * angle}rad) scaleY(${Math.cos(roll)})`;
        this.canvas.style.transform = pose;
        if (this.print) {
            this.print.ink.style.transform = pose;
        }
        c.scale(side, 1);
        return Math.sin(roll);
    }

    private fold(open: number, progress: number, bank: number) {
        const { c, strip, print } = this;
        // Grow the paper and its print together along the flight path.
        const span = lerp(this.span, this.arrivalSpan, progress);
        const narrow = lerp(strip.length, span, turn(this.age / gatherTime));
        const spread = turn(open / wingsFlat);
        const flat = turn(open / 0.32);
        const w = lerp(narrow / 2, this.width, spread);
        const depth = turn(this.age / foldTime);
        const h = lerp(strip.size * 0.57, span * 0.3, depth);
        const ridge = w * (-1 + 0.32 * depth);
        const keel = h * 0.38 * depth * (1 - flat);
        const lean = depth * (0.08 + bank * 0.32);
        const top = lerp(h * (1 + lean), this.height, spread);
        const bottom = lerp(h * (1 - lean), this.height, spread);
        const nose: Vertex = [w, 0];
        const back: Vertex = [lerp(ridge, -w, flat), 0];
        const far = wing(w, -top, [ridge, 0], flat, open);
        const near = wing(
            w,
            bottom,
            [ridge + w * 0.12 * depth, keel * 0.66],
            flat,
            open - 0.08,
        );

        const spine: Vertex = [back[0], keel];
        if (open > 0) {
            const outline = [
                back,
                ...far.edge,
                nose,
                ...near.edge.reverse(),
                spine,
            ];
            c.globalAlpha = flat;
            this.paper(outline, top, bottom);
            c.globalAlpha = 1;
            if (print && near.corner === 1) {
                // Both corners now match the live article, pixel for pixel.
                this.copy.before(this.canvas);
                print.ink.remove();
                this.print = null;
                this.copy.style.opacity = "";
                this.copy.style.pointerEvents = "";
            } else {
                print?.draw(nose, back, spine, far, near);
            }
        }

        // The narrow underside of the spine tucks under the nearer wing.
        polygon(c, [back, nose, spine], strip.night ? "#ae6424" : "#0a246a");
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
            const typeScale = (1 - 0.52 * depth) * (span / this.span);
            const size = strip.size * typeScale;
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
                    w + x * typeScale,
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
