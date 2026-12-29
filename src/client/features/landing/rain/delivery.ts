import {
    clamp,
    context,
    easeInOut,
    type Geometry,
    gradient,
    lerp,
    line,
    paper,
    polygon,
    smoothstep,
} from "./drawing";
import type { Rain } from "./rain";
import { stamp } from "./typecase";

type Clipping = ReturnType<Rain["lift"]>;
type Vertex = [number, number];

const launchDelay = 0.1;
const gatherTime = 0.16;
const foldTime = 0.24;
const fadeAt = 0.32;
const unfoldAt = 0.72;
const unfoldTime = 0.7;
const wingsFlat = 0.54;
const cornerSpan = 0.32;
const nearLag = 0.08;
const landing = (wingsFlat + cornerSpan + nearLag) * unfoldTime;
const settleTime = 0.18;

// A dart folds the corners at 45°, then bisects those folds at 22.5°.
const crease = Math.tan(Math.PI / 8);

function wing(w: number, h: number, root: Vertex, flat: number, open: number) {
    const lift = easeInOut((open - 0.13) / (wingsFlat - 0.13));
    const corner = easeInOut((open - wingsFlat) / cornerSpan);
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
    const box = sheet.getBoundingClientRect();
    // Keep the full paper height, but only print the visible story on the six folds.
    const page = sheet.cloneNode(true) as HTMLElement;
    for (const hidden of page.querySelectorAll("[inert]")) {
        hidden.remove();
    }
    const height = box.height / 2 + 14;
    const ink = document.createElement("div");
    ink.className = "rain-print";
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
        const face = page.cloneNode(true) as HTMLElement;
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
export function launchPlane(
    root: HTMLElement,
    copy: HTMLElement,
    g: Geometry,
    strip: Clipping,
    grabY: number,
    outgoing?: HTMLElement,
) {
    // A second catch takes over from the frame on screen. The previous
    // plane fades out while the new strip gathers.
    const initialOpacity = Number(copy.style.opacity || 1);
    const box = copy.getBoundingClientRect();
    const scene = root.getBoundingClientRect();
    const halfWidth = box.width / 2 + (g.portrait ? 10 : 16);
    const targetX = box.left - scene.left + box.width / 2;
    // The cover sits higher than the article on the first catch.
    const targetY = g.articleY;
    const launchSpan = clamp(82 * g.s, 58, 120);
    const arrivalSpan = Math.min(halfWidth * 1.4, launchSpan * 4);
    // Reflect the heading to avoid a full turn when a strip points up.
    const side = strip.x < targetX ? 1 : -1;
    const launchAngle = Math.atan2(
        Math.sin(strip.angle),
        side * Math.cos(strip.angle),
    );
    // Gather at the point that was pressed. Leave room for the first turn.
    const margin = launchSpan * 0.9;
    const launchX = clamp(
        strip.x + strip.tilt * (grabY - strip.y),
        margin,
        g.w - margin,
    );
    const launchY = clamp(grabY, margin, g.h - margin);
    const dx = (targetX - launchX) * side;
    const dy = targetY - launchY;
    const reach = Math.max(launchSpan * 1.2, dx * 0.32);
    const rise = Math.min(launchY - launchSpan * 0.7, dx * 0.36);
    const duration = 0.75 + clamp(Math.hypot(dx, dy) / g.s / 3800, 0, 0.26);

    const plane = document.createElement("div");
    const canvas = document.createElement("canvas");
    const c = resize(strip.length, strip.length);
    plane.className = "rain-flight";
    plane.inert = true;
    plane.append(canvas);
    root.append(plane);

    let age = 0;
    let opening = false;
    let print: ReturnType<typeof printSheet> | null = null;
    let halfHeight = 0;

    function resize(width: number, height: number) {
        // A banking wing can reach past the edges of the flat article.
        // Keep room for it and the shadow on both drawing surfaces.
        const extent = arrivalSpan * 1.1;
        const w = Math.max(width, extent) + 48;
        const h = Math.max(height, extent) + 48;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        return context(canvas, w, h, g.dpr);
    }

    function receive(page: number | null) {
        const sheet = copy.querySelector("article");
        if (!opening || page !== strip.story || !sheet) {
            return false;
        }
        print = printSheet(sheet, halfWidth, side);
        return true;
    }

    function restoreCopy() {
        copy.style.opacity = "";
        copy.style.pointerEvents = "";
    }

    function draw(dt: number, read: (page: number) => void) {
        age += dt;
        const gather = easeInOut(age / gatherTime);
        if (outgoing) {
            outgoing.style.opacity = String(1 - gather);
            if (gather === 1) {
                outgoing.remove();
                outgoing = undefined;
            }
        }
        const flight = age - launchDelay;
        const travel = flight / duration;
        const unfolding = flight - duration * unfoldAt;
        const settled = unfolding - landing;
        if (settled >= 0 && halfHeight) {
            canvas.style.opacity = String(1 - easeInOut(settled / settleTime));
            if (settled >= settleTime) {
                return true;
            }
        }
        if (!opening) {
            const fade = easeInOut((travel - fadeAt) / (unfoldAt - fadeAt));
            copy.style.opacity = String(initialOpacity * (1 - fade));
            if (unfolding >= 0) {
                opening = true;
                copy.style.pointerEvents = "none";
                read(strip.story);
            }
        }
        const open = print || halfHeight ? clamp(unfolding / unfoldTime) : 0;
        if (open > 0 && print && !halfHeight) {
            // Resize only on the frame that paints the new surface. Resizing
            // when React commits would clear the plane for a frame.
            halfHeight = print.height;
            resize(halfWidth * 2, halfHeight * 2);
            canvas.after(print.ink);
        }
        const { width, height } = canvas;
        c.clearRect(0, 0, width, height);
        c.save();
        c.translate(width / g.dpr / 2, height / g.dpr / 2);
        const progress = easeInOut(travel);
        const bank = fly(progress, gather);
        fold(open, progress, bank, gather, settled);
        c.restore();
        return false;
    }

    // A cubic arc lifts the nose clear of the type and flattens out at
    // the page. Steer along the tangent, including on right-to-left trips.
    function fly(t: number, gather: number) {
        const u = 1 - t;
        const travel = smoothstep(t);
        const x =
            lerp(strip.x, launchX, gather) +
            side * (dx * travel + 3 * reach * u * t * (u - t));
        const y =
            lerp(strip.y, launchY, gather) + dy * travel - 3 * rise * t * u * u;
        const heading = Math.atan2(
            2 * dy * t * u - rise * u * (1 - 3 * t),
            2 * dx * t * u + reach * (1 - 6 * t * u),
        );
        const angle = lerp(
            launchAngle,
            heading,
            easeInOut((age - 0.05) / (foldTime - 0.05)),
        );

        // Bank into the bend. Project the arc's acceleration across the
        // wings, then let the paper level out as the flight slows.
        const ax = (dx - 3 * reach) * (1 - 2 * t);
        const ay = dy * (1 - 2 * t) + rise * (2 - 3 * t);
        const across = ay * Math.cos(heading) - ax * Math.sin(heading);
        const roll = Math.atan2(2 * t * u * across, reach);

        // The sheet starts opening in flight. Move its ink and paper together.
        const skew = Math.atan(strip.tilt * (1 - gather));
        plane.style.transform = `translate(${x}px,${y}px) translate(-50%,-50%) skewX(${skew}rad) rotate(${side * angle}rad) scaleY(${Math.cos(roll)})`;
        c.scale(side, 1);
        return Math.sin(roll);
    }

    function fold(
        open: number,
        t: number,
        bank: number,
        gather: number,
        settled: number,
    ) {
        // Grow the paper and its print together along the flight path.
        const span = lerp(launchSpan, arrivalSpan, t);
        const narrow = lerp(strip.length, span, gather);
        const spread = easeInOut(open / wingsFlat);
        const flat = easeInOut(open / 0.32);
        const w = lerp(narrow / 2, halfWidth, spread);
        const depth = easeInOut(age / foldTime);
        const h = lerp(strip.size * 0.57, span * 0.3, depth);
        const ridge = w * (-1 + 0.32 * depth);
        const keel = h * 0.38 * depth * (1 - flat);
        const lean = depth * (0.08 + bank * 0.32);
        const top = lerp(h * (1 + lean), halfHeight, spread);
        const bottom = lerp(h * (1 - lean), halfHeight, spread);
        const nose: Vertex = [w, 0];
        const back: Vertex = [lerp(ridge, -w, flat), 0];
        const far = wing(w, -top, [ridge, 0], flat, open);
        const near = wing(
            w,
            bottom,
            [ridge + w * 0.12 * depth, keel * 0.66],
            flat,
            open - nearLag,
        );

        // The shadow closes in as the last corner drops. The folds soften
        // a little later, leaving the paper edge to disappear last.
        const creases = 1 - easeInOut((settled + 0.04) / 0.14);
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
            const shadow = 1 - easeInOut((settled + 0.08) / 0.1);
            paintPaper(outline, top, bottom, shadow, creases);
            c.globalAlpha = 1;
            if (print && near.corner === 1) {
                // Both corners now match the live article, pixel for pixel.
                copy.before(plane);
                print.ink.remove();
                print = null;
                restoreCopy();
            } else {
                print?.draw(nose, back, spine, far, near);
            }
        }

        // The narrow underside of the spine tucks under the nearer wing.
        polygon(c, strip.night ? "#ae6424" : "#0a246a", back, nose, spine);
        for (const { tail, lift, tip, corner, point } of [far, near]) {
            const edge: Vertex = [w, tail[1] * (1 - depth)];
            face([tip, tail, edge, nose], tail[1], depth, lift);
            if (lift < 0.5) {
                c.globalAlpha = depth;
                line(c, ...tip, ...nose, 1.4, paper);
                line(c, ...tail, ...edge, 1, paper);
            }
            if (open > 0) {
                c.globalAlpha = flat * creases;
                line(c, ...tail, ...nose, 1, "#7a634e55");
                face([point, nose, tip], tail[1], flat, corner);
                c.globalAlpha = lift * creases;
                line(c, ...tip, ...nose, 1, "#7a634e66");
            }
            c.globalAlpha = 1;
        }

        if (flat < 1) {
            // Keep the original ink, even where an end is still in the cloud.
            const slope = Math.atan2(top * depth, 2 * w);
            const typeScale = (1 - 0.52 * depth) * (span / launchSpan);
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
            c.scale(1, side);
            for (const { glyph, x } of strip.type) {
                stamp(c, glyph, strip.night ? 0 : 1, size, w + x * typeScale);
            }
            c.restore();
        }
    }

    function face(points: Vertex[], h: number, fold: number, lift: number) {
        if (lift >= 0.5) {
            // The reverse is already part of the sheet. Only its shade
            // changes as the paper lowers onto the page.
            c.globalAlpha = 1 - lift;
            polygon(c, h < 0 ? "#fffef5" : "#55401e", ...points);
            return;
        }
        c.save();
        if (lift > 0) {
            c.shadowColor = "#30211480";
            c.shadowBlur = 12 * lift;
            c.shadowOffsetY = 8 * lift;
        }
        polygon(c, strip.color, ...points);
        c.restore();
        c.globalAlpha = fold;
        c.fillStyle = gradient(c, 0, h, [
            [0, h > 0 ? "#fff9e854" : "#111c3f54"],
            [1, h > 0 ? "#111c3f22" : "#fff9e833"],
        ]);
        c.fill();
    }

    function paintPaper(
        outline: Vertex[],
        top: number,
        bottom: number,
        shadow: number,
        creases: number,
    ) {
        c.save();
        c.shadowColor = `rgba(52, 35, 6, ${shadow / 3})`;
        c.shadowOffsetY = 4 * shadow;
        c.shadowBlur = 12 * shadow;
        polygon(c, paper, ...outline);
        c.restore();
        c.save();
        c.globalAlpha *= creases;
        const spine = top / (top + bottom);
        c.fillStyle = gradient(c, -top, bottom, [
            [0, "#fffeef66"],
            [spine - 0.03, "#62462512"],
            [spine, "#4e36162a"],
            [spine + 0.005, "#fffef099"],
            [1, "#9a733216"],
        ]);
        c.fill();
        c.restore();
        c.strokeStyle = "#705c3944";
        c.stroke();
    }

    return {
        get pendingPage() {
            return opening ? undefined : strip.story;
        },
        receive,
        draw,
        handOff() {
            outgoing?.remove();
            return plane;
        },
        dispose() {
            outgoing?.remove();
            plane.remove();
            restoreCopy();
        },
    };
}
