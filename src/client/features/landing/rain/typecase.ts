import { type Drawing, ink, layer, paper } from "./drawing";
import { interruptions } from "./edition";

// A single piece of type moves from the printed line to the water.
// Rasterize each face once, including its alternate inks. No text is
// measured or rasterized inside the animation loop.
const alphabet = Array.from(new Set(`${interruptions.join("")}♪`));
const em = 32;
const cell = 44;
const columns = 16;
const band = Math.ceil(alphabet.length / columns) * cell;
const colors = [ink, paper, "#ffdd97"] as const;
export type Pigment = 0 | 1 | 2;

export interface Glyph {
    sheet: HTMLCanvasElement;
    u: number;
    v: number;
    advance: number;
    left: number;
    right: number;
    above: number;
    below: number;
}

function cast(bold: boolean, serif: boolean) {
    const c = layer(columns * cell, band * colors.length);
    const family = serif
        ? "Georgia,serif"
        : "'IBM Plex Sans Variable',sans-serif";
    c.font = `${bold ? "650 " : ""}${em}px ${family}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    const face = new Map<string, Glyph>();
    for (const [i, character] of alphabet.entries()) {
        const u = (i % columns) * cell;
        const v = Math.floor(i / columns) * cell;
        const metrics = c.measureText(character);
        face.set(character, {
            sheet: c.canvas,
            u,
            v,
            advance: metrics.width / em,
            left: metrics.actualBoundingBoxLeft / em,
            right: metrics.actualBoundingBoxRight / em,
            above: metrics.actualBoundingBoxAscent / em,
            below: metrics.actualBoundingBoxDescent / em,
        });
        for (const [row, fill] of colors.entries()) {
            c.fillStyle = fill;
            c.fillText(character, u + cell / 2, v + cell / 2 + row * band);
        }
    }
    return face;
}

export class Typecase {
    private readonly roman = cast(false, true);
    private readonly bold = cast(true, true);
    private readonly sans = cast(false, false);
    private readonly heavy = cast(true, false);

    face(bold: boolean, serif: boolean) {
        if (bold) {
            return serif ? this.bold : this.heavy;
        }
        return serif ? this.roman : this.sans;
    }
}

// Project the ink box onto the normal to the cloth. A narrow "i" and
// a wide "W" touch at different heights, even on the same line of type.
export function inkDepth(
    glyph: Glyph,
    size: number,
    slope: number,
    angle: number,
    tilt: number,
) {
    const sin = Math.sin(angle),
        cos = Math.cos(angle);
    const y = 1 - slope * tilt;
    const u = sin * y - slope * cos;
    const v = cos * y + slope * sin;
    return (
        size *
        (u * (u < 0 ? -glyph.left : glyph.right) +
            v * (v < 0 ? -glyph.above : glyph.below))
    );
}

export function stamp(
    c: Drawing,
    glyph: Glyph,
    color: Pigment,
    size: number,
    x: number,
    y: number,
) {
    const side = size * (cell / em);
    c.drawImage(
        glyph.sheet,
        glyph.u,
        glyph.v + color * band,
        cell,
        cell,
        x - side / 2,
        y - side / 2,
        side,
        side,
    );
}

export const padding = 4;

export function typeset(text: string, face: Map<string, Glyph>, size: number) {
    const line = [];
    let length = padding;
    // The last letter leads the descent. Offsets stay fixed as the
    // umbrella takes letters from that end of the line.
    for (let i = text.length - 1; i >= 0; i--) {
        const character = text.charAt(i);
        const glyph = face.get(character);
        if (glyph) {
            const width = glyph.advance * size;
            line.push({
                glyph,
                offset: length + width / 2,
                space: character === " ",
            });
            length += width;
        }
    }
    return { text, size, line: line.reverse(), length: length + padding };
}

export type Headline = ReturnType<typeof typeset>;
