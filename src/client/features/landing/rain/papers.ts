import {
    type Drawing,
    type Geometry,
    layer,
    type Point,
    randomStream,
} from "./drawing";
import { interruptions } from "./edition";
import { Newsprint } from "./newsprint";
import {
    type Headline,
    padding,
    stamp,
    type Typecase,
    typeset,
} from "./typecase";

export const printOpacity = 0.86;
// Loose print keeps part of the sheet's sideways speed as it falls.
export const windCarry = 0.18;
const margin = 20; // Room for the torn fibres and shadow.
const randomDirection = () => (Math.random() < 0.5 ? -1 : 1);
type Print = Point & { headline: Headline; whole: boolean };
type Edge = { top: number; bottom: number };
type Wind = { depth: number; spacing: number };
// Falling type keeps its place in the stack even after the sheet leaves.
export type PrintLayer = { depth: number; order: number; opacity: number };
export type InkFilter = (layer: PrintLayer | null) => boolean;
type Sheet = Point & {
    angle: number;
    speed: number;
    wind: Wind;
    layer: PrintLayer;
    cut: Edge[];
    width: number;
    height: number;
    pauseScale: number;
    phraseWait: number;
    letterWait: number;
    paper: HTMLCanvasElement;
    ink: Drawing;
    phrases: Print[];
};

function behind(a: PrintLayer | null, b: PrintLayer) {
    return (
        !a || a.depth < b.depth || (a.depth === b.depth && a.order < b.order)
    );
}

// Released ink is in front of its own paper and behind every nearer one.
function between(back?: PrintLayer, front?: PrintLayer): InkFilter {
    return (layer) =>
        (!back || !behind(layer, back)) && (!front || behind(layer, front));
}

function edgeAt(sheet: Sheet, x: number) {
    return sheet.cut[Math.round(x - sheet.x + sheet.width / 2)];
}

// The print can run at a slight angle across the cut paper.
export function position(sheet: Sheet, x: number, y: number) {
    const cos = Math.cos(sheet.angle),
        sin = Math.sin(sheet.angle);
    return { x: sheet.x + x * cos - y * sin, y: sheet.y + x * sin + y * cos };
}

// Tear a skewed clipping along the grain. A corner can lose a sliver or
// a whole wedge. Subdivide each tear down to individual paper fibres.
function clipping(
    width: number,
    height: number,
    angle: number,
    rand: () => number,
) {
    const cut: Edge[] = [];
    const path = new Path2D();
    const fibres = new Path2D();
    const tilt = Math.tan(angle) * width;
    function corner(x: number, y: number) {
        return {
            x: x * width,
            y: y * (height - Math.abs(tilt)) + x * tilt - Math.min(0, tilt),
        };
    }
    const inset = () => rand() ** 3 * 0.24;
    const start = corner(0, 0.28 + rand() * 0.44);
    let from = start;
    let lowest = start.y;
    path.moveTo(start.x, start.y);
    function tear(to: Point) {
        const dx = to.x - from.x,
            dy = to.y - from.y;
        const length = Math.hypot(dx, dy);
        if (length > 1) {
            const across = 0.37 + rand() * 0.26;
            const offset =
                (rand() - 0.5) *
                Math.min(
                    0.52,
                    1.05 / Math.sqrt(length),
                    (height * 0.12) / length,
                );
            tear({
                x: from.x + dx * across - dy * offset,
                y: from.y + dy * across + dx * offset,
            });
            tear(to);
            return;
        }
        // Keep the edge by column for both loose letters and whole phrases.
        const x = Math.round(to.x);
        cut[x] ??= { top: to.y, bottom: to.y };
        const edge = cut[x];
        edge.top = Math.min(edge.top, to.y);
        edge.bottom = Math.max(edge.bottom, to.y);
        const fray = rand();
        const fibreX = to.x + fray - 0.5;
        const fibreY = to.y + rand() * 1.6 - 0.8;
        path.lineTo(fibreX, fibreY);
        // The contour runs clockwise. Leave wisps of exposed pulp
        // projecting along the outward normal of the tear.
        const tuft = fray ** 6 * 2.8;
        fibres.moveTo(fibreX - dy, fibreY + dx);
        fibres.lineTo(fibreX + dy * tuft, fibreY - dx * tuft);
        lowest = Math.max(lowest, fibreY, fibreY - dx * tuft);
        from = to;
    }
    tear(corner(inset(), rand() ** 2 * 0.16));
    tear(corner(1 - inset(), rand() ** 2 * 0.16));
    tear(corner(1, 0.28 + rand() * 0.44));
    tear(corner(1 - inset(), 1 - rand() ** 3 * 0.32));
    const split = 0.3 + rand() * 0.4;
    tear(corner(split + 0.02, 1 - rand() ** 3 * 0.35));
    tear(corner(split - 0.02, 1 - rand() ** 3 * 0.35));
    tear(corner(inset(), 1 - rand() ** 3 * 0.32));
    tear(start);
    path.closePath();
    return { cut, path, lowest, fibres };
}

function stock(
    width: number,
    height: number,
    scale: number,
    depth: number,
    { path, fibres }: ReturnType<typeof clipping>,
    newsprint: Newsprint,
) {
    const surface = () => {
        const c = layer(width + margin * 2, height + margin * 2, scale);
        c.translate(margin, margin);
        return c;
    };
    const c = surface();
    c.save();
    c.shadowColor = depth === 1 ? "#1c160e99" : "#1c160e59";
    c.shadowBlur = 7 * scale;
    c.shadowOffsetY = 3 * scale;
    c.fillStyle = "#fff9e6";
    c.fill(path);
    c.restore();
    const wash = c.createLinearGradient(0, 0, 0, height);
    wash.addColorStop(0, "#fff9e6");
    wash.addColorStop(0.55, depth === 1 ? "#f5eedb" : "#dddccc");
    wash.addColorStop(1, depth === 0 ? "#c4c6b7" : "#ddd4bd");
    c.fillStyle = wash;
    c.fill(path);
    newsprint.draw(c, width, height, path);
    c.lineJoin = "round";
    c.lineWidth = 0.85;
    c.strokeStyle = "#fffdf1b8";
    c.stroke(path);
    c.lineWidth = 0.55;
    c.stroke(fibres);
    return { paper: c.canvas, ink: surface() };
}

// The full run of type must lie inside its own torn edges and outside
// the edges of every sheet in front of it.
function clearOfEdge(
    sheet: Sheet,
    origin: Point,
    width: number,
    size: number,
    paper = sheet,
) {
    const start = origin.x - paper.x + paper.width / 2;
    const center = origin.y - paper.y + paper.height;
    const slope = Math.tan(sheet.angle);
    const half = size / 2 + 0.6;
    for (let dx = -width / 2; dx <= width / 2; dx++) {
        const edge = paper.cut[Math.round(start + dx)];
        const at = center + slope * dx;
        if (paper === sheet) {
            if (!edge || at - half < edge.top || at + half > edge.bottom) {
                return false;
            }
        } else if (edge && at + half > edge.top && at - half < edge.bottom) {
            return false;
        }
    }
    return true;
}

export class Papers {
    private readonly rand = randomStream(1545);
    private readonly sky = randomStream(4990);
    private readonly grain = randomStream(1219);
    private readonly newsprint = new Newsprint();
    private readonly sheets: Sheet[] = [];
    private readonly interval: number;
    private readonly unprinted: string[] = [];
    private readonly groups: string[] = [];
    private order = 0;
    private next = 0.24;
    private direction = randomDirection();
    private nextLetter = 0;
    private previous = -Infinity;

    constructor(
        private readonly g: Geometry,
        private readonly type: Typecase,
    ) {
        const unit = Math.min(g.w * 0.26, Math.max(156, 205 * g.s));
        this.interval = Math.max(0.9, (1280 * g.s) / g.w);
        // Distant scraps cross the sky more slowly than the ones in front.
        for (const depth of [0, 0.5, 1]) {
            const spacing = unit * (2.12 + depth * 1.1);
            const offset = depth === 1 ? 0.28 : -0.32;
            const narrowOffset = depth === 1 ? 0.86 : depth * 0.88 - 0.42;
            const start = spacing * (g.w < 450 ? narrowOffset : offset);
            const wind = { depth, spacing };
            for (let x = start; x < g.w + spacing / 2 + margin; x += spacing) {
                this.sheets.push(this.make(x, wind));
            }
        }
    }

    // Deal a new order every time we exhaust the copy. Keep a long
    // interruption in print, but let its words fall in smaller groups.
    private nextText(limit: number) {
        if (!this.groups.length) {
            if (!this.unprinted.length) {
                this.unprinted.push(...interruptions);
            }
            const i = Math.floor(this.rand() * this.unprinted.length);
            const [copy = ""] = this.unprinted.splice(i, 1);
            let text = "";
            for (const word of copy.split(" ")) {
                if (text && text.length + word.length > limit) {
                    this.groups.push(text);
                    text = "";
                }
                text = text ? `${text} ${word}` : word;
            }
            this.groups.push(text);
        }
        return this.groups.shift() ?? "";
    }

    private make(x: number, wind: Wind): Sheet {
        const { w, s, dpr, top } = this.g;
        const { depth, spacing } = wind;
        const rand = this.rand;
        const scale =
            (w < 450 ? 0.31 : 0.19) + 0.17 * depth + this.sky() * 0.43;
        const width = Math.round(spacing * scale);
        const speed =
            -Math.max(36 * s, w / 27) * (0.26 + 0.47 * depth + 0.42 * scale);
        const limit = top - 44 * s;
        const reach = Math.min(
            limit,
            top * (0.27 + depth * 0.32 + this.sky() * 0.2),
        );
        const small = scale < (w < 450 ? 0.51 : 0.42);
        const aspect = this.sky();
        const height = Math.min(
            width * 0.86,
            reach * (small ? 0.56 + aspect * 0.2 : 0.86 + aspect * 1.12),
        );
        const angle =
            (this.sky() - 0.5) * Math.min(0.42, (height * 0.82) / width);
        const tear = clipping(width, height, angle, this.grain);
        const { cut, path, lowest } = tear;
        // Keep even the longest torn tip clear of the perched bird.
        const y = Math.min(reach, limit + height - lowest);
        // Count only paper below the top of the screen. A narrow or deeply
        // torn scrap needs more time between drops to keep its print.
        const area = cut.reduce(
            (sum, edge) =>
                sum + Math.max(0, edge.bottom - Math.max(edge.top, height - y)),
            0,
        );
        const { paper, ink } = stock(
            width,
            height,
            dpr,
            depth,
            tear,
            this.newsprint,
        );
        const phrases: Print[] = [];
        const layer = {
            depth,
            order: this.order++,
            opacity: printOpacity * (0.56 + depth * 0.44),
        };
        const sheet = {
            x,
            y,
            angle,
            wind,
            layer,
            speed,
            width,
            height,
            pauseScale: (140 * s * top) / area,
            phraseWait: 0,
            letterWait: 0,
            ink,
            phrases,
            paper,
            cut,
        };
        const size = Math.max(
            6 + depth * 0.75,
            (8 + depth * 2 + rand() * 1.5) * Math.min(s, top / 100),
        );
        const group = Math.floor(Math.min(top - y, height * 0.9) / size);
        const trim = ink.getTransform();
        ink.translate(width / 2, height);
        ink.rotate(angle);
        ink.globalAlpha = layer.opacity;
        const overhang = (Math.abs(Math.tan(angle)) * width) / 2;
        for (
            let y = size / 2 - overhang;
            y > -height - overhang;
            y -= size * 1.09
        ) {
            let left = -width / 2;
            while (left < width / 2) {
                const face = this.type.face(rand() < 0.35, rand() < 0.82);
                const headline = typeset(this.nextText(group), face, size);
                const origin = left + headline.length / 2;
                for (const piece of headline.line) {
                    if (!piece.space) {
                        stamp(
                            ink,
                            piece.glyph,
                            0,
                            size,
                            left + headline.length - piece.offset,
                            y,
                        );
                    }
                }

                // A whole line can leave from the lower rows without
                // crossing too much print. Elsewhere, let single letters go.
                phrases.push({
                    x: origin,
                    y,
                    headline,
                    whole:
                        rand() > 0.2 &&
                        headline.line.length > 1 &&
                        -y <= size * 4 + overhang &&
                        clearOfEdge(
                            sheet,
                            position(sheet, origin, y),
                            headline.length - 2 * padding,
                            size,
                        ),
                });
                left += headline.length;
            }
        }
        ink.save();
        ink.setTransform(trim);
        ink.globalAlpha = 1;
        // Trim the printed layer once, instead of clipping each glyph.
        ink.globalCompositeOperation = "destination-in";
        ink.fill(path);
        ink.globalCompositeOperation = "destination-out";
        ink.lineJoin = "round";
        ink.lineWidth = Math.min(4, 4 * s);
        ink.stroke(path);
        ink.restore();
        return sheet;
    }

    bottom(x: number) {
        let bottom = 0;
        for (const sheet of this.sheets) {
            const edge = edgeAt(sheet, x);
            if (edge) {
                bottom = Math.max(bottom, sheet.y - sheet.height + edge.bottom);
            }
        }
        return bottom + 4;
    }

    visibleAt(x: number, y: number) {
        const front = this.sheets.findLast((sheet) => {
            const edge = edgeAt(sheet, x);
            const at = y - sheet.y + sheet.height;
            return edge && at >= edge.top && at <= edge.bottom;
        });
        return between(front?.layer);
    }

    move(dt: number, held?: Source) {
        this.next -= dt;
        this.nextLetter -= dt;
        for (let i = this.sheets.length - 1; i >= 0; i--) {
            const sheet = this.sheets[i];
            if (!sheet) {
                continue;
            }
            sheet.phraseWait -= dt;
            sheet.letterWait -= dt;
            // Keep the preview under the pointer while one end is pinned.
            if (sheet === held?.sheet) {
                continue;
            }
            sheet.x += sheet.speed * dt;
            const { wind } = sheet;
            // The trailing sheet sets the next gap. New paper is already in
            // its layer, shadow and all, before it crosses the right edge.
            if (
                wind !== this.sheets[i + 1]?.wind &&
                sheet.x + wind.spacing / 2 < this.g.w + margin
            ) {
                this.sheets.splice(
                    i + 1,
                    0,
                    this.make(sheet.x + wind.spacing, wind),
                );
            }
            if (sheet.x + sheet.width / 2 < -margin) {
                this.sheets.splice(i, 1);
            }
        }
    }

    // A word half hidden by another page must not suddenly come to the front.
    private visible(sheet: Sheet, origin: Point, width: number, size: number) {
        const half = width / 2;
        if (
            origin.x < half ||
            origin.x > this.g.w - half ||
            origin.y < size * 0.6 + Math.abs(sheet.angle) * half
        ) {
            return false;
        }
        for (let i = this.sheets.length - 1; i >= 0; i--) {
            const other = this.sheets[i];
            if (!other || other === sheet) {
                break;
            }
            if (
                Math.abs(origin.x - other.x) <= other.width / 2 + half &&
                !clearOfEdge(sheet, origin, width, size, other)
            ) {
                return false;
            }
        }
        return true;
    }

    // Only the ink layer changes. Nothing fills the hole as the page drifts.
    private erase(
        sheet: Sheet,
        x: number,
        y: number,
        width: number,
        size: number,
    ) {
        sheet.ink.clearRect(x - width / 2, y - size * 0.54, width, size * 1.08);
    }

    take(home: number, end: number) {
        if (this.next > 0) {
            return null;
        }
        const { s } = this.g;
        const { direction } = this;
        for (const sheet of this.sheets) {
            if (
                sheet.phraseWait > 0 ||
                Math.abs(sheet.x - home) > sheet.width
            ) {
                continue;
            }
            for (const [i, p] of sheet.phrases.entries()) {
                if (!p.whole) {
                    continue;
                }
                const { length, size, line } = p.headline;
                const origin = position(sheet, p.x, p.y);
                const anchor = direction > 0 ? line[0] : line.at(-1);
                if (!anchor) {
                    continue;
                }
                const radius = anchor.offset - length / 2;
                const pin = position(sheet, p.x - radius, p.y);
                // Allow for the swing around a left-hand pin as well as
                // the wind, so the line needn't double back to land.
                const downwind =
                    origin.x + sheet.speed * 0.8 - Math.max(0, radius) * 0.6;
                if (
                    home > downwind ||
                    home < downwind - 28 * s ||
                    downwind < length / 2 ||
                    downwind > this.g.w - length / 2 ||
                    (Math.abs(this.previous - origin.x) <
                        length * 0.5 + 43 * s &&
                        this.next > -0.34) ||
                    !this.visible(sheet, origin, length, size)
                ) {
                    continue;
                }
                const top =
                    Math.max(this.bottom(pin.x), this.bottom(home)) + size;
                const room = end - top - length - size;
                if (room < size * 0.5) {
                    continue;
                }
                this.erase(sheet, p.x, p.y, length, size);
                sheet.phrases.splice(i, 1);
                // Measure offsets from the falling end so the first letter
                // to touch the cloth is always the last one in the array.
                if (direction < 0) {
                    line.reverse();
                    for (const piece of line) {
                        piece.offset = length - piece.offset;
                    }
                }
                this.direction = randomDirection();
                this.previous = origin.x;
                sheet.phraseWait =
                    (0.45 + this.rand() * 0.6) * sheet.pauseScale;
                this.next =
                    (0.3 + this.rand() * 0.38) * Math.min(1.7, this.interval);
                return {
                    sheet,
                    x: p.x - radius,
                    y: p.y,
                    radius,
                    direction,
                    headline: p.headline,
                    release: 0.32 + this.rand() * 0.56,
                };
            }
        }
        return null;
    }

    pluck() {
        if (this.nextLetter > 0) {
            return null;
        }
        const { w } = this.g;
        this.nextLetter = (0.042 + this.rand() * 0.028) * this.interval;
        const start = Math.floor(this.rand() * this.sheets.length);
        for (let i = 0; i < this.sheets.length; i++) {
            const sheet = this.sheets[(i + start) % this.sheets.length];
            if (
                !sheet ||
                sheet.letterWait > 0 ||
                sheet.x < -sheet.width / 2 ||
                sheet.x > w + sheet.width / 2
            ) {
                continue;
            }
            const row = Math.floor(this.rand() * sheet.phrases.length);
            for (let k = 0; k < sheet.phrases.length; k++) {
                const p = sheet.phrases[(row + k) % sheet.phrases.length];
                if (!p) {
                    continue;
                }
                const { size, line, length } = p.headline;
                // Reserve complete phrases for the long drops.
                if (p.whole) {
                    continue;
                }
                const j = Math.floor(this.rand() * line.length);
                const piece = line[j];
                if (!piece || piece.space) {
                    continue;
                }
                const x = p.x + length / 2 - piece.offset;
                const width = size * piece.glyph.advance;
                const origin = position(sheet, x, p.y);
                if (
                    !clearOfEdge(sheet, origin, width, size) ||
                    !this.visible(sheet, origin, width, size)
                ) {
                    continue;
                }
                this.erase(sheet, x, p.y, width, size);
                sheet.letterWait =
                    (0.06 + this.rand() * 0.09) * sheet.pauseScale;
                line.splice(j, 1);
                return {
                    ...origin,
                    glyph: piece.glyph,
                    size,
                    angle: sheet.angle,
                    vx: sheet.speed,
                    layer: sheet.layer,
                };
            }
        }
        return null;
    }

    draw(c: Drawing, drawInk: (includes: InkFilter) => void) {
        let back: PrintLayer | undefined;
        for (const p of this.sheets) {
            drawInk(between(back, p.layer));
            c.globalAlpha = 1;
            const x = p.x - p.width / 2 - margin,
                y = p.y - p.height - margin;
            const w = p.width + margin * 2,
                h = p.height + margin * 2;
            c.drawImage(p.paper, x, y, w, h);
            c.drawImage(p.ink.canvas, x, y, w, h);
            back = p.layer;
        }
        drawInk(between(back));
    }
}

export type Source = NonNullable<ReturnType<Papers["take"]>>;
