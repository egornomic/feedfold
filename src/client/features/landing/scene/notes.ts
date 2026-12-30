import type { ReadingProgress } from "../newspaper/reading";
import {
    blue,
    clamp,
    type Drawing,
    type Geometry,
    type Point,
} from "./drawing";

// A tiny hand-lettered set of marginalia, drawn from pen strokes.
const hand: Record<string, [number, Path2D]> = {
    a: [12, new Path2D("M10 10Q8 6 4 10Q-1 18 2 19Q5 21 10 10Q8 21 11 18")],
    c: [10, new Path2D("M8 11Q10 7 6 8C1 9 -2 23 9 17")],
    e: [11, new Path2D("M2 14C13 13 10 4 5 9C-2 16 1 24 11 16")],
    h: [13, new Path2D("M0 19L6 0L1 18Q10 3 10 11Q7 21 12 17")],
    i: [6, new Path2D("M4 9Q0 21 5 18M6 4L6.6 3.2")],
    l: [7, new Path2D("M2 13Q11 2 7 1C4 0 -3 25 6 17")],
    n: [13, new Path2D("M4 8L1 19Q8 6 10 9Q7 23 13 17")],
    o: [11, new Path2D("M10 11Q6 4 2 13C-2 26 13 18 9 8")],
    p: [12, new Path2D("M5 8L-1 26M3 15C10 -1 18 16 4 19")],
    s: [9, new Path2D("M9 10C8 5 2 10 4 13Q11 21 0 18")],
    t: [8, new Path2D("M7 3Q-2 27 8 17M1 10L11 9")],
    u: [13, new Path2D("M3 8C-1 19 1 23 6 16L11 8Q6 21 12 18")],
    y: [12, new Path2D("M4 8Q-4 32 12 8C2 45 -9 29 11 19")],
};
export function annotations(
    c: Drawing,
    g: Geometry,
    q: Point,
    alpha: number,
    { page, finished }: ReadingProgress,
) {
    const { w, x, R, rim, top, book, floor, portrait, s } = g;
    const scale = portrait ? 0.83 : clamp(s, 0.84, 1.35);
    function note(
        word: string,
        px: number,
        py: number,
        tx: number,
        ty: number,
        tilt: number,
        light = false,
    ) {
        c.save();
        c.globalAlpha = alpha;
        c.lineWidth = 1.7 * scale;
        c.lineJoin = c.lineCap = "round";
        c.strokeStyle = light ? "#fff1c8" : blue;
        const length =
            [...word].reduce((a, ch) => a + (hand[ch]?.[0] ?? 0) + 1, 0) *
            scale;
        c.save();
        c.translate(px, py);
        c.rotate(tilt);
        c.translate(-length / 2, -12 * scale);
        c.scale(scale, scale);
        c.lineWidth = 1.98;
        for (const ch of word) {
            const item = hand[ch];
            if (!item) {
                continue;
            }
            c.stroke(item[1]);
            c.translate(item[0] + 1, -0.15);
        }
        c.restore();
        const dx = tx - px,
            dy = ty - py;
        const sx =
            Math.abs(dx) > Math.abs(dy) * 0.8
                ? px + Math.sign(dx) * (length * 0.55 + 6)
                : px;
        const sy = sx === px ? py + 16 * Math.sign(dy) : py + tilt * (sx - px);
        const cx = (sx + tx) * 0.5 - dy * 0.27,
            cy = (sy + ty) * 0.5 + dx * 0.27;
        c.beginPath();
        c.moveTo(sx, sy);
        c.quadraticCurveTo(cx, cy, tx, ty);
        c.stroke();
        c.translate(tx, ty);
        c.rotate(Math.atan2(ty - cy, tx - cx));
        c.beginPath();
        c.moveTo(-8, -4);
        c.quadraticCurveTo(-3, -1, 0, 0);
        c.lineTo(-8, 4.7);
        c.stroke();
        c.restore();
    }

    if (portrait) {
        note(
            "play",
            x,
            rim - (rim - top) * 0.48,
            x + R * 0.36,
            rim - (rim - top) * 0.31,
            -0.13,
            true,
        );
        if (page === null) {
            note("open", w * 0.45, book.y, book.x - 26, book.y, -0.11);
        }
        note("pull", q.x + 1, q.y + 58, q.x - 2, q.y + 23, -1.4);
        if (!finished) {
            // Leave room for both rows of controls on short phones.
            const y = Math.min(book.y + 38, floor - 108);
            note("catch", w * 0.27, y, w * 0.065, y - 22, -0.05);
        }
    } else {
        note(
            "play",
            x,
            R * 0.007 + (rim + top) / 2,
            x + R * 0.23,
            top + (rim - top) * 0.62,
            -0.09,
            true,
        );
        note("pull", q.x - 7 * s, q.y + 79 * s, q.x, q.y + 25 * s, -0.16);
        if (page === null) {
            note(
                "open",
                book.x - 132 * s,
                book.y - 28 * s,
                book.x - 47 * s,
                book.y - 3 * s,
                -0.14,
            );
        }
        if (!finished) {
            note(
                "catch",
                x - R * 0.843,
                rim + (floor - rim) * 0.64,
                x - R - 22 * s,
                rim + (floor - rim) * 0.62,
                -0.15,
            );
        }
        note(
            "sail",
            x + R * 0.07,
            floor - 21 * s,
            x - R * 0.1,
            floor + 31 * s,
            0.05,
        );
    }
}
