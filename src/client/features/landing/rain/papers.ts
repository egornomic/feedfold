import {
    clamp,
    type Drawing,
    type Geometry,
    layer,
    type Point,
    randomStream,
} from "./drawing";
import { interruptions } from "./edition";
import { type Headline, stamp, type Typecase, typeset } from "./typecase";

export const printOpacity = 0.86;
const randomDirection = () => (Math.random() < 0.5 ? -1 : 1);
type Print = Point & { headline: Headline; whole: boolean };
type Sheet = Point & {
    angle: number;
    speed: number;
    dip: number;
    width: number;
    height: number;
    paper: HTMLCanvasElement;
    ink: Drawing;
    phrases: Print[];
};

// The lower edge is the origin for the paper and its print.
export function position(sheet: Sheet, x: number, y: number) {
    const cos = Math.cos(sheet.angle),
        sin = Math.sin(sheet.angle);
    return { x: sheet.x + x * cos - y * sin, y: sheet.y + x * sin + y * cos };
}

// Cut the fibres and shade the sheet once, before it enters the sky.
function stock(
    width: number,
    height: number,
    scale: number,
    rand: () => number,
) {
    const c = layer(width + 40, height + 40, scale);
    c.translate(20, 20);
    const path = new Path2D();
    path.moveTo(0, 0);
    path.lineTo(width, 0);
    const edge = (
        at: (t: number, roughness: number) => void,
        steps: number,
    ) => {
        let grain = 0;
        for (let i = 0; i <= steps; i++) {
            grain = grain * 0.94 + rand() * 1.4 - 0.7;
            at(i / steps, grain + rand() * 1.3);
        }
    };
    edge((t, d) => path.lineTo(width + d, t * height), Math.ceil(height * 2));
    edge(
        (t, d) => path.lineTo((1 - t) * width, height + d),
        Math.ceil(width * 2),
    );
    edge((t, d) => path.lineTo(d, (1 - t) * height), Math.ceil(height * 2));
    path.closePath();
    c.save();
    c.shadowColor = "#1c160ecc";
    c.shadowBlur = 7 * scale;
    c.shadowOffsetY = 3 * scale;
    c.fillStyle = "#fff9e6";
    c.fill(path);
    c.restore();
    c.clip(path);
    const wash = c.createLinearGradient(0, 0, width, height);
    wash.addColorStop(0, "#dbd4bd");
    wash.addColorStop(0.55, rand() < 0.5 ? "#eee6ce" : "#d6ceba");
    wash.addColorStop(1, "#f5eedb");
    c.fillStyle = wash;
    c.fillRect(-6, 0, width + 12, height + 6);
    c.lineWidth = 2.3;
    c.strokeStyle = "#fff9e7ce";
    c.stroke(path);
    return c.canvas;
}

export class Papers {
    private readonly rand = randomStream(1545);
    private readonly sheets: Sheet[] = [];
    private readonly spacing: number;
    private readonly interval: number;
    private readonly unprinted: string[] = [];
    private readonly groups: string[] = [];
    private next = 0.24;
    private direction = randomDirection();
    private nextLetter = 0;
    private previous = -Infinity;

    constructor(
        private readonly g: Geometry,
        private readonly type: Typecase,
    ) {
        this.spacing = Math.min(g.w * 0.45, Math.max(156, 205 * g.s));
        this.interval = Math.max(0.9, (1280 * g.s) / g.w);
        for (const side of [-1, 1]) {
            for (
                let d = this.spacing * 0.25;
                d < g.x + this.spacing * 1.6;
                d += this.spacing
            ) {
                this.add(side, d);
            }
        }
        this.move(0);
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

    private add(side: number, distance: number) {
        const { s, dpr, top, x } = this.g;
        const rand = this.rand;
        const width = this.spacing * (1.12 + rand() * 0.22);
        const height = top + this.spacing * 0.22;
        const ink = layer(width, height, dpr);
        const phrases: Print[] = [];
        const size = Math.max(8.5, (9.5 + rand() * 3.2) * s);
        const group = Math.floor((top * 1.25) / size);
        ink.globalAlpha = printOpacity;
        for (let y = height - 6 - size / 2; y > 0; y -= size * 1.09) {
            let left = 6;
            while (left < width - 6) {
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
                    x: origin - width / 2,
                    y: y - height,
                    headline,
                    whole:
                        left + headline.length < width - 4 &&
                        rand() > 0.2 &&
                        headline.line.length > 1 &&
                        height - y <= size * 4,
                });
                left += headline.length;
            }
        }
        this.sheets.push({
            x: x + side * distance,
            y: -height,
            speed: side * Math.max(18 * s, this.g.w / 50),
            angle: side * (rand() * 0.36 - 0.09),
            dip: (rand() - 0.52) * 0.18 * top,
            width,
            height,
            ink,
            phrases,
            paper: stock(width, height, dpr, rand),
        });
    }

    bottom(x: number) {
        let bottom = 0;
        for (const sheet of this.sheets) {
            const dx = x - sheet.x;
            if (Math.abs(dx) < sheet.width / 2) {
                bottom = Math.max(bottom, sheet.y + Math.tan(sheet.angle) * dx);
            }
        }
        return bottom + 4;
    }

    private edge(distance: number) {
        const { w, top } = this.g;
        const wave = Math.sin((Math.PI * Math.max(0, distance)) / w);
        const rise = clamp(0.65 - distance / this.spacing);
        return top * (0.255 + 0.415 * wave ** 2 - 0.8 * rise);
    }

    move(dt: number, held?: Source) {
        this.next -= dt;
        this.nextLetter -= dt;
        const { x: middle } = this.g;
        for (let i = this.sheets.length - 1; i >= 0; i--) {
            const sheet = this.sheets[i];
            // Keep the preview under the pointer while one end is pinned.
            if (!sheet || sheet.speed === held?.sheet.speed) {
                continue;
            }
            sheet.x += sheet.speed * dt;
            const side = Math.sign(sheet.speed);
            const d = (sheet.x - middle) * side;
            sheet.y = this.edge(d) + sheet.dip;
            if (d > middle + this.spacing * 0.85) {
                this.add(side, d - (this.spacing * this.sheets.length) / 2);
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
            const dx = origin.x - other.x,
                dy = origin.y - other.y;
            const cos = Math.cos(other.angle),
                sin = Math.sin(other.angle);
            if (
                Math.abs(dx * cos + dy * sin) < other.width / 2 + half &&
                dy * cos - dx * sin <
                    size / 2 + Math.abs(sheet.angle - other.angle) * half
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
        sheet.ink.clearRect(
            x + (sheet.width - width) / 2,
            y + sheet.height - size * 0.54,
            width,
            size * 1.08,
        );
    }

    take(home: number, end: number) {
        if (this.next > 0) {
            return null;
        }
        const { s } = this.g;
        const { direction } = this;
        for (const sheet of this.sheets) {
            if (Math.abs(sheet.x - home) > sheet.width) {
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
                const drop = pin.x + sheet.speed;
                const edge = origin.x + sheet.speed;
                if (
                    Math.abs(drop - home) > 32 * s ||
                    edge < length / 2 ||
                    edge > this.g.w - length / 2 ||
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
                this.next =
                    (0.45 + this.rand() * 0.63) * Math.min(1.7, this.interval);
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
        this.nextLetter = (0.068 + this.rand() * 0.048) * this.interval;
        const start = Math.floor(this.rand() * this.sheets.length);
        for (let i = 0; i < this.sheets.length; i++) {
            const sheet = this.sheets[(i + start) % this.sheets.length];
            if (
                !sheet ||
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
                    Math.abs(x) + width / 2 > sheet.width / 2 - 2 ||
                    !this.visible(sheet, origin, width, size)
                ) {
                    continue;
                }
                this.erase(sheet, x, p.y, width, size);
                line.splice(j, 1);
                return {
                    ...origin,
                    glyph: piece.glyph,
                    size,
                    angle: sheet.angle,
                    vx: sheet.speed,
                };
            }
        }
        return null;
    }

    draw(c: Drawing) {
        c.globalAlpha = 1;
        for (const p of this.sheets) {
            const { width, height } = p;
            c.save();
            c.translate(p.x, p.y);
            c.rotate(p.angle);
            c.translate(-width / 2, -height);
            c.drawImage(p.paper, -20, -20, width + 40, height + 40);
            c.drawImage(p.ink.canvas, 0, 0, width, height);
            c.restore();
        }
    }
}

export type Source = NonNullable<ReturnType<Papers["take"]>>;
