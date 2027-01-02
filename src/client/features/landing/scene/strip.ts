import { blue, type Drawing, lerp, type Point } from "./drawing";
import { type Glyph, type Headline, stamp } from "./glyphs";
import { type PrintLayer, printOpacity } from "./papers";
import type { Peel } from "./peel";

const bendLength = 3.2;
const highlightedPaper = (night: boolean) => (night ? "#ffd36a" : blue);

export type Strip = Point &
    Headline & {
        home: number;
        edge: boolean;
        background: boolean;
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

export function stripPose(strip: Strip, y = strip.y - strip.length / 2) {
    const x = strip.x + strip.tilt * (y - strip.end);
    return (
        strip.peel?.pose(x, strip.tilt) ?? {
            x,
            y,
            angle: (strip.direction * Math.PI) / 2,
            tilt: strip.tilt,
            lift: 1,
        }
    );
}

// The reader can catch only the part that remains on the strip.
export function stripDistance(strip: Strip, x: number, y: number) {
    if (strip.peel) {
        const pose = stripPose(strip);
        const dy = y - pose.y;
        const dx = x - pose.x - pose.tilt * dy;
        const cos = Math.cos(pose.angle),
            sin = Math.sin(pose.angle);
        const along = Math.abs(dx * cos + dy * sin);
        return pose.lift > 0.1 && along < strip.length / 2 + 5
            ? Math.abs(dy * cos - dx * sin)
            : Infinity;
    }
    if (y < strip.y - strip.length - 5 || y > strip.y - strip.cut + 5) {
        return Infinity;
    }
    return Math.abs(x - strip.x - strip.tilt * (y - strip.end));
}

// Lift just the part that's still in the rain. Keep the original type,
// including the spacing and the cut left by letters already shed.
export function clipStrip(strip: Strip, night: boolean) {
    const bottom = strip.y - strip.cut;
    const tail = strip.y - strip.length;
    const top = strip.peel ? tail : Math.max(tail, 0);
    const y = (top + bottom) / 2;
    const center = stripPose(strip, y);
    return {
        story: strip.story,
        x: center.x,
        y: center.y,
        tilt: center.tilt,
        angle: center.angle,
        length: Math.max(1, bottom - top),
        size: strip.size,
        color: highlightedPaper(night),
        night,
        type: strip.line
            .filter((p) => !p.space && strip.y - p.offset > top - strip.size)
            .map((p) => ({
                glyph: p.glyph,
                x: strip.direction * (strip.y - p.offset - y),
            })),
    };
}

export type Clipping = ReturnType<typeof clipStrip>;

// Work in the strip's own coordinates. Along the line is positive x.
// The last three em buckle outwards under load. A quadratic bend shares
// position and tangent with the straight paper at both ends.
export function bend(strip: Strip, along: number) {
    const length = strip.size * bendLength;
    const u = Math.max(0, 1 + along / length);
    const t = Math.min(1, u);
    const weight = t * (2 * u - t);
    const turn = -strip.curl;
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
    strip: Strip,
    start: number,
    end: number,
    height: number,
) {
    if (!strip.curl) {
        c.fillRect(start, -height / 2, end - start, height);
        return;
    }
    const from = Math.max(start, -strip.size * bendLength);
    c.beginPath();
    c.moveTo(start, -height / 2);
    for (const side of [-1, 1]) {
        for (let i = 0; i <= 10; i++) {
            const t = side < 0 ? i / 10 : 1 - i / 10;
            const p = bend(strip, lerp(from, end, t));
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

export function drawStrip(
    c: Drawing,
    strip: Strip,
    night: boolean,
    active: boolean,
    opacity: number,
) {
    if (!strip.line.length || strip.y - strip.cut <= 0) {
        return;
    }
    const pigment = night ? (active ? 0 : 2) : active ? 1 : 0;
    const lead = strip.peel ? strip.length / 2 : strip.y - strip.end;
    const pose = stripPose(strip, strip.y - lead);
    c.save();
    c.translate(pose.x, pose.y);
    c.transform(1, 0, pose.tilt, 1, 0, 0);
    c.rotate(pose.angle);
    const height = strip.size * 1.14;
    if (active) {
        c.save();
        c.scale(strip.direction, strip.direction);
        c.fillStyle = highlightedPaper(night);
        c.globalAlpha = opacity;
        backing(c, strip, lead - strip.length, lead - strip.cut, height);
        c.restore();
    }
    const alpha = lerp(
        strip.layer?.opacity ?? printOpacity,
        strip.opacity,
        pose.lift,
    );
    c.globalAlpha = opacity * (active ? 1 : alpha * (night ? 0.81 : 1));
    for (const piece of strip.line) {
        if (
            !piece.space &&
            (strip.peel || strip.y - piece.offset > -strip.size)
        ) {
            const along = lead - piece.offset;
            if (!strip.curl || along < -strip.size * bendLength) {
                stamp(
                    c,
                    piece.glyph,
                    pigment,
                    strip.size,
                    strip.direction * along,
                );
            } else {
                const p = bend(strip, along);
                c.save();
                c.translate(strip.direction * p.x, strip.direction * p.y);
                c.rotate(p.angle);
                stamp(c, piece.glyph, pigment, strip.size);
                c.restore();
            }
        }
    }
    c.restore();
}
