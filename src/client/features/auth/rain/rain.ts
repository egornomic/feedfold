import type { Umbrella } from "./canopy";
import {
    blue,
    clamp,
    type Drawing,
    type Geometry,
    ink,
    lerp,
    type Point,
    paper,
    polygon,
    randomStream,
    tau,
} from "./drawing";
import { interruptions, stories } from "./edition";
import { Letters } from "./letters";
import type { Poster } from "./poster";
import { type Glyph, inkDepth, stamp, type Typecase } from "./typecase";
import type { Water } from "./water";

const padding = 4;
const bendLength = 3.2;
const stillTilt = -0.108;

type Strip = Point & {
    home: number;
    edge: boolean;
    face: Map<string, Glyph>;
    size: number;
    reverse: boolean;
    speed: number;
    fall: number;
    curl: number;
    compression: number;
    tilt: number;
    end: number;
    opacity: number;
    text: string;
    length: number;
    // Each offset measures the centre of a glyph from the leading end.
    line: { glyph: Glyph; offset: number; space: boolean }[];
    cut: number;
    story: number;
};
type Plane = Point & {
    age: number;
    story: number;
    title: string;
    length: number;
};

// Start with an interruption that fits between the type clouds and the
// cloth. Later ones can be longer and feed through a word at a time.
function openingIndex(a: Strip, room: number) {
    let best = 0;
    let longest = 0;
    let shortest = Infinity;
    for (const [index, text] of interruptions.entries()) {
        let length = padding * 2;
        for (const ch of text) {
            length += (a.face.get(ch)?.advance ?? 0) * a.size;
        }
        if (length < shortest) {
            shortest = length;
            if (!longest) {
                best = index;
            }
        }
        if (length <= room && length > longest) {
            if (index === 0) {
                return 0;
            }
            best = index;
            longest = length;
        }
    }
    return best;
}

// Work in the strip's own coordinates. Along the line is positive x.
// The last three em buckle outwards under load. A quadratic bend shares
// position and tangent with the straight paper at both ends.
function bend(a: Strip, along: number) {
    const length = a.size * bendLength;
    const u = Math.max(0, 1 + along / length);
    const t = Math.min(1, u);
    const weight = t * (2 * u - t);
    const turn = -a.curl;
    const shorten = Math.abs(turn) * 0.62;
    const gradient = (2 * t) / length;
    const dx = 1 - shorten * gradient;
    const dy = turn * gradient;
    return {
        x: along - shorten * weight,
        y: turn * weight,
        angle: Math.atan2(dy, dx),
        dx,
        dy,
    };
}

function backing(
    c: Drawing,
    a: Strip,
    start: number,
    end: number,
    height: number,
) {
    if (!a.curl) {
        c.fillRect(start, -height / 2, end - start, height);
        return;
    }
    const from = Math.max(start, -a.size * bendLength);
    c.beginPath();
    c.moveTo(start, -height / 2);
    for (const side of [-1, 1]) {
        for (let i = 0; i <= 10; i++) {
            const t = side < 0 ? i / 10 : 1 - i / 10;
            const p = bend(a, lerp(from, end, t));
            const offset = (side * height) / 2;
            c.lineTo(
                p.x - Math.sin(p.angle) * offset,
                p.y + Math.cos(p.angle) * offset,
            );
        }
    }
    c.lineTo(start, height / 2);
    c.fill();
}

export class Rain {
    private readonly random = randomStream(6238);
    private readonly strips: Strip[] = [];
    private readonly sideSpan: number;
    private readonly dust: (Point & {
        size: number;
        speed: number;
        glyph: Glyph;
    })[] = [];
    private wind = 0;
    private gustSpeed = 0;
    private opening = 0;
    private sequence = 0;
    private outside = 0;
    private unread: readonly number[];
    private count = 0;
    private plane: Plane | null = null;
    readonly letters: Letters;
    hover: Strip | null = null;

    constructor(
        private readonly g: Geometry,
        private readonly c: Drawing,
        private readonly sky: Poster,
        water: Water,
        unread: readonly number[],
        private readonly type: Typecase,
    ) {
        this.letters = new Letters(g, water);
        this.unread = unread;
        const { w, x, R, s, portrait } = g;
        const margin = x - R;
        const sides = Math.max(
            1,
            Math.floor(g.sideWidth / (portrait ? 16 : 21 * s)),
        );
        this.sideSpan = g.sideWidth / sides;
        const main = portrait
            ? Math.ceil(R / 50) * 2
            : Math.round(R / (94 * s)) * 2;
        const lane = (home: number, edge: boolean) => {
            const i = this.strips.length;
            const bold = i % 4 === 0 || i === 1 || i === sides * 2;
            const size = portrait
                ? bold
                    ? 12
                    : 10
                : Math.max(11, (bold ? 16 : 11 + this.random() * 2) * s);

            const strip: Strip = {
                home,
                x: home,
                y: 0,
                edge,
                size,
                face: type.face(bold, i % 2 === 0),
                speed: (33 + this.random() * 29) * s,
                opacity: 0.66 + this.random() * 0.32,
                fall: 0,
                curl: 0,
                compression: 0,
                reverse: i % 8 === 1,
                tilt: edge ? 0 : stillTilt,
                end: edge ? g.floor : g.heightAt(home),
                text: "",
                length: 0,
                line: [],
                cut: 0,
                story: 0,
            };
            this.reset(strip, true);
            this.strips.push(strip);
        };
        for (let i = 0; i < sides; i++) {
            const home = (i + 0.5) * this.sideSpan;
            lane(home, true);
            lane(w - home, true);
        }
        // Put the opening headline on the left shoulder so its whole
        // descent stays in view. Keep the centre clear for the perched bird.
        const gap = Math.min(R * 0.17, 58 * s);
        const shoulder = Math.floor(main / 5);
        for (let i = 0; i < main; i++) {
            const column = (i + shoulder) % main;
            const distance =
                ((column + 0.35 + this.random() * 0.3) * 2 * (R - gap)) / main;
            lane(margin + distance + (column >= main / 2 ? gap * 2 : 0), false);
        }
        // Interleave thinning across the print as the edition gets shorter.
        this.strips.sort(
            (a, b) => ((a.home * 0.618) % 1) - ((b.home * 0.618) % 1),
        );
        this.setUnread(unread);
        const chars = interruptions.join("").replaceAll(" ", "");
        const count = Math.round(clamp(w / (s * 26), 22, 86));
        for (let i = 0; i < count; i++) {
            const px =
                i % 3 === 0
                    ? i % 2
                        ? w - this.random() * margin
                        : this.random() * margin
                    : this.random() * w;
            const end = Math.abs(px - x) < R ? g.heightAt(px) : g.floor;
            const depth = this.random();
            const glyph = type
                .face(false, true)
                .get(chars.charAt(Math.floor(this.random() * chars.length)));
            if (!glyph) {
                continue;
            }
            this.dust.push({
                x: px,
                y: lerp(this.cloud(px), end, this.random()),
                glyph,
                size: (9 + depth * 7) * s,
                speed: (64 + depth * 92) * s,
            });
        }
    }

    private cloud(x: number) {
        return this.sky.cloud?.[Math.round(x)] ?? 0;
    }

    private reset(a: Strip, first: boolean) {
        // Give the canopy and the open water separate, full cycles. Both
        // strides are coprime with the number of interruptions.
        const n = a.edge ? this.outside++ : this.sequence++;
        const start = this.cloud(a.x);
        const firstHeadline = !a.edge && n === 0;
        const clearance = a.end - this.cloud(a.x - (a.end - start) * stillTilt);
        const lead = Math.min(0.65 * a.speed, clearance * 0.23);
        if (firstHeadline) {
            this.opening = openingIndex(a, clearance - lead);
        }
        const index = a.edge ? 1 + n * 17 : this.opening + n * 13;
        a.text = interruptions[index % interruptions.length] ?? "";
        a.story = this.unread.length
            ? (this.unread[n % this.unread.length] ?? 0)
            : 0;
        a.line.length = 0;
        let offset = padding;
        for (let i = a.text.length - 1; i >= 0; i--) {
            const character = a.text.charAt(i);
            const glyph = a.face.get(character);
            if (glyph) {
                const width = glyph.advance * a.size;
                a.line.push({
                    glyph,
                    offset: offset + width / 2,
                    space: character === " ",
                });
                offset += width;
            }
        }
        a.line.reverse();
        a.length = offset + padding;
        a.y = first
            ? lerp(start + 10, a.end, this.random())
            : start - (0.52 + 1.8 * this.random()) * a.speed;
        if (firstHeadline) {
            a.y = a.end - clamp(clearance - a.length, 2, lead);
            a.opacity = 0.98;
        }
        if (first && !a.edge && n === 1) {
            a.y = start - 0.48 * a.speed;
        }
        if (first && a.edge && n < 2) {
            a.y = n ? this.g.floor * 0.69 : start + a.length + 18;
        }
        a.cut = a.curl = a.compression = 0;
        a.fall = a.speed;
    }

    note(x: number, y: number) {
        const glyph = this.type.face(true, true).get("♪");
        if (glyph) {
            this.letters.release({
                glyph,
                x,
                y: y - 10 * this.g.s,
                size: 16 * this.g.s,
                alpha: 1,
            });
        }
    }

    setUnread(unread: readonly number[]) {
        const restart = !this.unread.length && !!unread.length;
        this.unread = unread;
        this.count = Math.ceil(
            this.strips.length * (unread.length / stories.length),
        );
        this.hover = null;
        this.plane = null;
        if (!unread.length) {
            this.letters.clear();
            return;
        }
        for (const [i, a] of this.strips.entries()) {
            if (restart) {
                this.reset(a, true);
            } else if (!unread.includes(a.story)) {
                a.story = unread[i % unread.length] ?? 0;
            }
        }
    }

    get pendingStory() {
        return this.plane?.story;
    }
    get flock() {
        return this.strips.map((a) => ({
            x: a.x,
            y: clamp(a.y - 10, this.cloud(a.x) + 12, a.end),
            text: a.text,
        }));
    }

    find(x: number, y: number) {
        if (y < this.cloud(x) - 2) {
            return null;
        }
        let best: Strip | null = null;
        let distance = this.g.portrait ? 19 : 15;
        for (let i = 0; i < this.count; i++) {
            const a = this.strips[i];
            if (!a || y < a.y - a.length - 5 || y > a.y - a.cut + 5) {
                continue;
            }
            const d = Math.abs(x - a.x - a.tilt * (y - a.end));
            if (d < distance) {
                best = a;
                distance = d;
            }
        }
        return best;
    }

    gust(dx: number) {
        this.gustSpeed = clamp(this.gustSpeed + dx * 0.004, -0.5, 0.5);
    }

    catchStrip(a: Strip, x: number, y: number) {
        if (this.plane) {
            return;
        }
        this.hover = null;
        const title = stories[a.story]?.title ?? "";
        this.plane = { x, y, story: a.story, title, length: a.length, age: 0 };
        this.reset(a, false);
    }

    private step(a: Strip, dt: number, lean: number, roof: Umbrella) {
        const { x, R, s, floor } = this.g;
        const pad = a.size * 0.62;
        const attached = !a.edge && (a.cut > 0 || a.compression > 0);
        if (attached) {
            // Even a strip held for a preview still weighs on the cloth.
            // Transfer its remaining weight to the foot of the curl.
            const end = roof.surface(a.x);
            a.y += end - a.end;
            a.end = end;
            roof.press(a.x + a.curl, 8.5 * (a.length - a.cut - padding) * dt);
        }
        if (a === this.hover) {
            return;
        }
        if (a.edge) {
            // The head and tail must stay in the same lane during gusts.
            const drift = this.sideSpan / 2 - pad;
            const low = a.home - drift,
                high = a.home + drift;
            a.x = clamp(a.home + this.wind * s * 18, low, high);
            a.tilt = clamp(
                lean * 0.41,
                (a.x - high) / floor,
                (a.x - low) / floor,
            );
        } else {
            // The foot stays planted while the tail still catches wind.
            a.tilt = clamp(lean, -0.23, 0.22);
            if (attached) {
                const slope = roof.slope(a.x, a.size);
                const outward = a.x < x ? -1 : 1;
                const reach = (outward * 0.86 * a.size) / (1 + Math.abs(slope));
                a.curl += (reach - a.curl) * (1 - Math.exp(-dt * 13));
                // The paper crumples, so it presents less area to the air.
                if (a.cut) {
                    a.fall +=
                        (a.speed * 3.25 - a.fall) * (1 - Math.exp(-dt * 4.8));
                }
            } else {
                a.x = clamp(
                    a.home + this.wind * s * 48,
                    x - R + pad,
                    x + R - pad,
                );
                a.end = roof.surface(a.x);
                const near = clamp(1 - (a.end - a.y) / (a.size * 4));
                a.fall = a.speed * (1 + 1.26 * near ** 2);
            }
        }
        a.y += a.fall * dt;
        this.split(a, roof, dt);
        if (!a.line.length) {
            this.reset(a, false);
        }
    }

    private split(a: Strip, roof: Umbrella, dt: number) {
        if (a.y < a.end - a.size) {
            return;
        }
        while (a.line.length) {
            const piece = a.line.at(-1);
            if (!piece) {
                break;
            }
            const { glyph, offset, space } = piece;
            const p = bend(a, a.y - a.end - offset);
            const x = a.x + a.tilt * p.x - p.y;
            const y = a.end + p.x;
            const angle = Math.PI / 2 + p.angle;
            const slope = a.edge ? 0 : roof.slope(x, a.size);
            const surface = a.edge ? a.end : roof.surface(x);
            const bottom = space
                ? (a.size * glyph.advance) / 2
                : inkDepth(glyph, a.size, slope, angle, a.tilt);
            const overlap = y + bottom - surface;
            if (overlap < 0 && !a.compression) {
                break;
            }
            const first = !a.cut;
            if (first && !a.edge) {
                // Spread the incoming momentum over the time it takes the
                // strip to buckle. The leading letter stays on the cloth
                // until it is pushed sideways by the rest of the line.
                const ems = (a.length - padding * 2) / a.size;
                if (!a.compression) {
                    a.compression = 0.055 + 0.003 * ems;
                }
                const step = Math.min(dt, a.compression);
                const force = a.fall * (3 + 2.65 * ems);
                roof.press(x, (force * step) / (1 + slope * slope));
                a.compression -= step;
                if (a.compression) {
                    a.y -= overlap;
                    return;
                }
            }
            a.line.pop();
            a.cut = offset + (glyph.advance * a.size) / 2;
            if (!space) {
                // Detach precisely on contact, carrying the direction of the
                // curved paper into the loose letter.
                this.letters.release(
                    {
                        glyph,
                        x,
                        y: surface - bottom,
                        size: a.size,
                        alpha: a.opacity * (this.sky.night ? 0.81 : 1),
                    },
                    {
                        atPool: a.edge,
                        angle,
                        tilt: a.tilt,
                        reverse: a.reverse,
                        vx: (a.tilt * p.dx - p.dy) * a.fall,
                        vy: p.dx * a.fall,
                        load: 0.15,
                    },
                );
                if (first && !a.edge) {
                    a.fall *= 0.4;
                }
            }
        }
    }

    private drawStrip(a: Strip, active: boolean, opacity: number) {
        if (a.y - a.cut <= 0) {
            return;
        }
        const { c } = this;
        const { night } = this.sky;
        c.save();
        c.translate(a.x, a.end);
        c.transform(1, 0, a.tilt, 1, 0, 0);
        c.rotate(Math.PI * 0.5);
        const lead = a.y - a.end;
        const height = a.size * 1.14;
        if (active || !night) {
            c.fillStyle = active
                ? night
                    ? "#ffd36a"
                    : blue
                : a.reverse
                  ? ink
                  : paper;
            c.globalAlpha = opacity * (active ? 1 : a.reverse ? 0.88 : 0.94);
            backing(c, a, lead - a.length, lead - a.cut, height);
        }
        const pigment = night ? (active ? 0 : 2) : active || a.reverse ? 1 : 0;
        c.globalAlpha = opacity * (active ? 1 : a.opacity * (night ? 0.81 : 1));
        for (const piece of a.line) {
            if (!piece.space && a.y - piece.offset > -a.size) {
                const along = lead - piece.offset;
                if (!a.curl || along < -a.size * bendLength) {
                    stamp(c, piece.glyph, pigment, a.size, along, 0);
                } else {
                    const p = bend(a, along);
                    c.save();
                    c.translate(p.x, p.y);
                    c.rotate(p.angle);
                    stamp(c, piece.glyph, pigment, a.size, 0, 0);
                    c.restore();
                }
            }
        }
        c.restore();
    }

    private get dustCount() {
        return Math.round(
            (this.unread.length / stories.length) * this.dust.length,
        );
    }

    private dustOpacity(size: number) {
        return ((this.sky.night ? 0.31 : 0.43) * size) / (16 * this.g.s);
    }

    tick(dt: number, t: number, roof: Umbrella) {
        const { w, x, R, floor, s } = this.g;
        this.letters.move(dt, roof);
        this.wind += (this.gustSpeed - this.wind) * (1 - Math.exp(-dt * 8));
        this.gustSpeed *= Math.exp(-dt * 3);
        const lean = this.wind + stillTilt + 0.036 * Math.sin(t * 0.81);
        for (let i = 0; i < this.count; i++) {
            const a = this.strips[i];
            if (a) {
                this.step(a, dt, lean, roof);
            }
        }
        const count = this.dustCount;
        for (let i = 0; i < count; i++) {
            const a = this.dust[i];
            if (!a) {
                continue;
            }
            const step = dt * a.speed;
            a.y += step;
            a.x += lean * step * 0.5;
            const under = Math.abs(a.x - x) < R;
            const end = under ? roof.surface(a.x) : floor;
            const size = a.size * 0.75;
            const slope = under ? roof.slope(a.x, size) : 0;
            const contact = end - inkDepth(a.glyph, size, slope, 0, 0);
            if (a.y >= contact || a.x < 0 || a.x > w) {
                if (a.x >= 0 && a.x <= w && a.y - end < 18 * s) {
                    this.letters.release(
                        {
                            glyph: a.glyph,
                            x: a.x,
                            y: contact,
                            size,
                            alpha: this.dustOpacity(a.size),
                        },
                        {
                            atPool: !under,
                            vx: a.speed * lean * 0.5,
                            vy: a.speed,
                        },
                    );
                }
                a.x = this.random() * w;
                a.y = this.cloud(a.x) - this.random() * 120 * s;
            }
        }
    }

    paint(opacity: number) {
        const { c, sky } = this;
        c.save();
        c.clip(sky.wetArea);
        const count = this.dustCount;
        for (let i = 0; i < count; i++) {
            const a = this.dust[i];
            if (a && a.y >= this.cloud(a.x)) {
                c.globalAlpha = opacity * this.dustOpacity(a.size);
                stamp(c, a.glyph, sky.night ? 2 : 0, a.size * 0.75, a.x, a.y);
            }
        }
        for (let i = 0; i < this.count; i++) {
            const a = this.strips[i];
            if (!a) {
                continue;
            }
            this.drawStrip(a, a === this.hover, opacity);
        }
        c.restore();
    }

    carry(c: Drawing, dt: number, paused: boolean) {
        if (!this.plane) {
            return;
        }
        const f = this.plane;
        f.age += paused ? 1 : dt;
        const p = clamp(f.age / 0.61);
        const a = 1 - (1 - p) ** 2.1;
        const { book, s } = this.g;
        const x = lerp(f.x, book.x, a);
        const y =
            lerp(f.y, book.y, a) -
            Math.sin(Math.PI * a) * Math.min(135 * s, Math.max(0, f.y * 0.58));
        c.save();
        c.translate(x, y);
        const fold = clamp(p * 3.4);
        c.rotate(lerp(Math.PI * 0.5, 0, fold) + Math.sin(a * 6.28) * 0.2);
        const l = lerp(f.length, 44 * s, fold);
        const w = lerp(17, 30 * s, fold);
        c.globalAlpha = clamp((1 - p) * 4);
        if (fold < 1) {
            c.save();
            c.beginPath();
            c.rect(-l * 0.5, -w * 0.46, l, w * 0.92);
            c.clip();
            c.fillStyle = blue;
            c.fillRect(-l * 0.5, -w * 0.46, l, w);
            c.fillStyle = paper;
            c.font = "14px Georgia";
            c.textBaseline = "middle";
            c.textAlign = "center";
            c.fillText(f.title, 0, 0, l);
            c.restore();
        }
        c.scale(book.x > f.x ? 1 : -1, 1);
        const flutter = 1 - Math.sin(p * tau * 2.7) * 0.32;
        const tip: [number, number] = [l * 0.56, 0];
        const spine: [number, number] = [-l * 0.26, 0];
        const wing: [number, number] = [-l * 0.5, -w * 0.5 * fold * flutter];
        polygon(c, [wing, tip, spine], blue);
        polygon(c, [tip, spine, [-l * 0.26, w * 0.27 * fold]], "#0c2476");
        polygon(
            c,
            [
                [-l * 0.48, w * 0.35 * fold * flutter],
                [-l * 0.07, -w * 0.06],
                tip,
            ],
            "#4265d7",
        );
        c.restore();
        if (p === 1) {
            this.plane = null;
            return f.story;
        }
        return;
    }
}
