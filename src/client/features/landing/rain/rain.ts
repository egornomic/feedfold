import type { Umbrella } from "./canopy";
import {
    blue,
    clamp,
    type Drawing,
    type Geometry,
    lerp,
    type Point,
    randomStream,
    tau,
} from "./drawing";
import { interruptions, stories } from "./edition";
import { Letters } from "./letters";
import {
    type InkFilter,
    Papers,
    type PrintLayer,
    printOpacity,
    windCarry,
} from "./papers";
import { Peel } from "./peel";
import type { Poster } from "./poster";
import {
    type Glyph,
    type Headline,
    inkDepth,
    padding,
    stamp,
    type Typecase,
    typeset,
} from "./typecase";
import type { Water } from "./water";

const bendLength = 3.2;
const stillTilt = -0.108;
const randomSpin = () =>
    (Math.random() < 0.5 ? -1 : 1) * (0.9 + Math.random() * 2.2);
const highlightedPaper = (night: boolean) => (night ? "#ffd36a" : blue);
const allInk = () => true;

export type Strip = Point &
    Headline & {
        home: number;
        edge: boolean;
        face: Map<string, Glyph>;
        layer: PrintLayer | null;
        peel: Peel | null;
        direction: number;
        initialSize: number;
        speed: number;
        fall: number;
        curl: number;
        compression: number;
        breeze: number;
        tilt: number;
        end: number;
        opacity: number;
        cut: number;
        story: number;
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
    private readonly papers: Papers;
    private readonly dust: (Point & {
        layer: PrintLayer | null;
        size: number;
        speed: number;
        glyph: Glyph;
        age: number;
        angle: number;
        spin: number;
        vx: number;
    })[] = [];
    private wind = 0;
    private gustSpeed = 0;
    private opening = 0;
    private sequence = 0;
    private outside = 0;
    private unread: readonly number[];
    private count = 0;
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
        this.papers = new Papers(g, type);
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
                layer: null,
                peel: null,
                direction: 1,
                initialSize: size,
                breeze: stillTilt,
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
                layer: null,
                x: px,
                y: lerp(this.cloud(px), end, this.random()),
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

    private cloud(x: number) {
        return this.sky.night ? 0 : this.papers.bottom(x);
    }

    // Night rain starts above the viewport. Keep only the drops that
    // have already passed the sheets when daylight returns.
    uncoverPapers() {
        for (const a of this.strips) {
            const tail = this.pose(a, a.y - a.length);
            if (!a.peel && tail.y < this.cloud(tail.x)) {
                this.reset(a, false);
            }
        }
        for (const a of this.dust) {
            if (a.y < this.cloud(a.x)) {
                a.y = -1;
            }
        }
    }

    private reset(a: Strip, first: boolean) {
        a.layer = null;
        a.peel = null;
        a.direction = 1;
        a.cut = a.curl = a.compression = 0;
        a.fall = a.speed;
        if (!first && !this.sky.night) {
            a.line = [];
            return;
        }
        a.size = a.initialSize;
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
        Object.assign(
            a,
            typeset(
                interruptions[index % interruptions.length] ?? "",
                a.face,
                a.size,
            ),
        );
        a.story = this.unread.length
            ? (this.unread[n % this.unread.length] ?? 0)
            : 0;
        a.y = first
            ? lerp(start + 10, a.end, this.random())
            : start - (0.52 + 1.8 * this.random()) * a.speed;
        if (firstHeadline) {
            a.y = a.end - clamp(clearance - a.length, 2, lead);
            a.opacity = 0.98;
        }
        if (first && this.sky.night && !a.edge && n === 1) {
            a.y = start - 0.48 * a.speed;
        }
        if (first && a.edge && n < 2) {
            a.y = n ? this.g.floor * 0.69 : start + a.length + 18;
        }
        // Open with a few complete lines already in the air. Leave the
        // other lanes free for ink that is still printed on the sheets.
        if (first && !this.sky.night) {
            a.y = Math.max(a.y, start + a.length + 5);
            if (!a.edge && (n % 2 === 1 || a.y > a.end)) {
                a.line = [];
            }
        }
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

    get flock() {
        return this.strips.map((a) => ({
            x: a.x,
            y: clamp(a.y - 10, this.cloud(a.x) + 12, a.end),
            text: a.text,
        }));
    }

    find(x: number, y: number) {
        const visible = this.sky.night ? allInk : this.papers.visibleAt(x, y);
        let best: Strip | null = null;
        let distance = this.g.portrait ? 19 : 15;
        for (let i = 0; i < this.count; i++) {
            const a = this.strips[i];
            if (!a?.line.length || !visible(a.layer)) {
                continue;
            }
            if (a.peel) {
                const p = this.pose(a);
                const dy = y - p.y;
                const dx = x - p.x - p.tilt * dy;
                const cos = Math.cos(p.angle),
                    sin = Math.sin(p.angle);
                const along = Math.abs(dx * cos + dy * sin);
                const d = Math.abs(dy * cos - dx * sin);
                if (p.lift > 0.1 && along < a.length / 2 + 5 && d < distance) {
                    best = a;
                    distance = d;
                }
                continue;
            }
            if (y < a.y - a.length - 5 || y > a.y - a.cut + 5) {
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

    // Lift just the part that's still in the rain. Keep the original type,
    // including the spacing and the cut left by letters already shed.
    lift(a: Strip) {
        const bottom = a.y - a.cut;
        const tail = a.y - a.length;
        const top = a.peel ? tail : Math.max(tail, 0);
        const y = (top + bottom) / 2;
        const center = this.pose(a, y);
        const clipping = {
            story: a.story,
            x: center.x,
            y: center.y,
            tilt: center.tilt,
            angle: center.angle,
            length: Math.max(1, bottom - top),
            size: a.size,
            color: highlightedPaper(this.sky.night),
            night: this.sky.night,
            type: a.line
                .filter((p) => !p.space && a.y - p.offset > top - a.size)
                .map((p) => ({
                    glyph: p.glyph,
                    x: a.direction * (a.y - p.offset - y),
                })),
        };
        this.hover = null;
        this.reset(a, false);
        return clipping;
    }

    private step(a: Strip, dt: number, breeze: number, roof: Umbrella) {
        if (!a.line.length) {
            if (this.sky.night) {
                this.reset(a, false);
                return;
            }
            const source = this.papers.take(a.home, a.end);
            if (!source) {
                return;
            }
            Object.assign(a, source.headline);
            a.layer = source.sheet.layer;
            a.story = this.unread[this.sequence++ % this.unread.length] ?? 0;
            // Hold the breeze at release so it can't reverse the last
            // few degrees of rotation as the line meets the cloth.
            a.direction = source.direction;
            a.breeze = breeze;
            a.peel = new Peel(source);
        }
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
        const lean = this.wind + (this.sky.night ? breeze : a.breeze);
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
        const tip = a.line.at(-1);
        if (a.peel && tip) {
            // End the turn when the leading ink meets the sloped cloth.
            // The empty space after the last letter has no weight.
            const slope = a.edge ? 0 : roof.slope(a.x, a.size);
            const depth = inkDepth(
                tip.glyph,
                a.size,
                slope,
                (a.direction * Math.PI) / 2,
                a.tilt,
            );
            const contact = a.end + tip.offset - depth / (1 - slope * a.tilt);
            const landed = a.peel.advance(dt, contact, a.speed);
            a.y = a.peel.y + a.length / 2;
            if (!landed) {
                return;
            }
            a.fall = a.peel.vy;
            a.peel = null;
        } else {
            a.y += a.fall * dt;
        }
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
            const angle = (a.direction * Math.PI) / 2 + p.angle;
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

    private pose(a: Strip, y = a.y - a.length / 2) {
        const x = a.x + a.tilt * (y - a.end);
        return (
            a.peel?.pose(x, a.tilt, this.g.w) ?? {
                x,
                y,
                angle: (a.direction * Math.PI) / 2,
                tilt: a.tilt,
                lift: 1,
            }
        );
    }

    private drawStrip(a: Strip, active: boolean, opacity: number) {
        if (!a.line.length || a.y - a.cut <= 0) {
            return;
        }
        const { c } = this;
        const { night } = this.sky;
        const pigment = night ? (active ? 0 : 2) : active ? 1 : 0;
        const lead = a.peel ? a.length / 2 : a.y - a.end;
        const pose = this.pose(a, a.y - lead);
        c.save();
        c.translate(pose.x, pose.y);
        c.transform(1, 0, pose.tilt, 1, 0, 0);
        c.rotate(pose.angle);
        const height = a.size * 1.14;
        if (active) {
            c.save();
            c.scale(a.direction, a.direction);
            c.fillStyle = highlightedPaper(night);
            c.globalAlpha = opacity;
            backing(c, a, lead - a.length, lead - a.cut, height);
            c.restore();
        }
        const alpha = lerp(
            a.layer?.opacity ?? printOpacity,
            a.opacity,
            pose.lift,
        );
        c.globalAlpha = opacity * (active ? 1 : alpha * (night ? 0.81 : 1));
        for (const piece of a.line) {
            if (!piece.space && (a.peel || a.y - piece.offset > -a.size)) {
                const along = lead - piece.offset;
                if (!a.curl || along < -a.size * bendLength) {
                    stamp(
                        c,
                        piece.glyph,
                        pigment,
                        a.size,
                        a.direction * along,
                        0,
                    );
                } else {
                    const p = bend(a, along);
                    c.save();
                    c.translate(a.direction * p.x, a.direction * p.y);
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
        return ((this.sky.night ? 0.31 : 0.43) * size) / (12 * this.g.s);
    }

    tick(dt: number, t: number, roof: Umbrella) {
        const { w, x, R, floor, s } = this.g;
        this.letters.move(dt, roof);
        if (!this.sky.night) {
            this.papers.move(dt, this.hover?.peel?.pinned);
        }
        this.wind += (this.gustSpeed - this.wind) * (1 - Math.exp(-dt * 8));
        this.gustSpeed *= Math.exp(-dt * 3);
        const breeze = stillTilt + 0.036 * Math.sin(t * 0.81);
        // Vary which part of the sky gets first choice of the fresh print.
        const first = Math.floor(t * 13);
        for (let i = 0; i < this.count; i++) {
            const a = this.strips[(i + first) % this.count];
            if (a) {
                this.step(a, dt, breeze, roof);
            }
        }
        const lean = this.wind + breeze;
        const count = this.dustCount;
        for (let i = 0; i < count; i++) {
            const a = this.dust[i];
            if (!a) {
                continue;
            }
            if (a.y < 0 && !this.sky.night) {
                const letter = this.papers.pluck();
                if (!letter) {
                    continue;
                }
                Object.assign(a, letter);
                a.age = 0;
            }
            a.age = clamp(a.age + dt / 0.55);
            // The ink starts at the angle of its printed row. Build up
            // spin as the letter pulls away and carry it into the landing.
            const free = clamp(a.age * 1.65);
            const spin = a.spin * free;
            const carry = a.layer ? a.vx * windCarry : 0;
            const vx = lerp(a.vx, carry + lean * a.speed * 0.5, a.age);
            const vy = a.speed * free;
            a.angle += spin * dt;
            a.y += vy * dt;
            a.x += vx * dt;
            const under = Math.abs(a.x - x) < R;
            const end = under ? roof.surface(a.x) : floor;
            const size = a.size;
            const slope = under ? roof.slope(a.x, size) : 0;
            const contact = end - inkDepth(a.glyph, size, slope, a.angle, 0);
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
                            angle: a.angle,
                            spin,
                            vx,
                            vy,
                        },
                    );
                }
                a.x = this.random() * w;
                a.y = -this.random() * 120 * s;
                a.layer = null;
                a.spin = randomSpin();
            }
        }
    }

    private drawInk(opacity: number, includes: InkFilter) {
        const { c, sky } = this;
        const count = this.dustCount;
        for (let i = 0; i < count; i++) {
            const a = this.dust[i];
            if (!a || a.y < 0 || !includes(a.layer)) {
                continue;
            }
            c.globalAlpha =
                opacity *
                lerp(
                    a.layer?.opacity ?? printOpacity,
                    this.dustOpacity(a.size),
                    a.age,
                );
            c.save();
            c.translate(a.x, a.y);
            c.rotate(a.angle);
            stamp(c, a.glyph, sky.night ? 2 : 0, a.size, 0, 0);
            c.restore();
        }
        for (let i = 0; i < this.count; i++) {
            const a = this.strips[i];
            if (a && includes(a.layer)) {
                this.drawStrip(a, a === this.hover, opacity);
            }
        }
    }

    paint(opacity: number) {
        const { c, sky } = this;
        c.save();
        c.clip(sky.wetArea);
        if (sky.night) {
            this.drawInk(opacity, allInk);
        } else {
            this.papers.draw(c, (includes) => this.drawInk(opacity, includes));
        }
        c.restore();
    }
}
