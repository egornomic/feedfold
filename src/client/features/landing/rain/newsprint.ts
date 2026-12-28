import { type Drawing, layer, line, randomStream } from "./drawing";

const tileSize = 192;

// Reuse the same pulp at several scales, from flecks to soft mottling.
function pulp() {
    const rand = randomStream(832);
    const c = layer(tileSize, tileSize);
    const dots = c.createImageData(tileSize, tileSize);
    const pixels = new Uint32Array(dots.data.buffer);
    for (let i = 0; i < pixels.length; i++) {
        const alpha = rand() ** 2 * 48;
        pixels[i] = (alpha << 24) | (rand() < 0.5 ? 0x324457 : 0xf6ffff);
    }
    c.putImageData(dots, 0, 0);
    for (let i = 0; i < 360; i++) {
        const x = rand() * tileSize,
            y = rand() * tileSize;
        line(
            c,
            x,
            y,
            x + rand() * 6 - 3,
            y + rand() * 3 - 1.5,
            0.4 + rand() * 0.6,
            rand() < 0.5 ? "#71593440" : "#fffef3a0",
        );
    }
    return c.createPattern(c.canvas, "repeat");
}

// A shallow fold with a soft shadow that fades into the paper.
function crease() {
    const c = layer(256, 96);
    const relief = c.createLinearGradient(0, 0, 0, 96);
    relief.addColorStop(0, "#fffeef00");
    relief.addColorStop(0.37, "#fffeef36");
    relief.addColorStop(0.46, "#fffef6ab");
    relief.addColorStop(0.54, "#54422b34");
    relief.addColorStop(0.66, "#69513219");
    relief.addColorStop(1, "#69513200");
    c.fillStyle = relief;
    // Let the ridge wander a little, especially where it dies away.
    for (let x = 0; x < 256; x++) {
        const t = (x - 128) / 128;
        const bend =
            12 * t ** 3 + 1.6 * Math.sin(t * 7) + 0.5 * Math.sin(t * 19);
        c.save();
        c.translate(x, bend);
        c.fillRect(0, 0, 1, 96);
        c.restore();
    }
    c.globalCompositeOperation = "destination-in";
    const fade = c.createRadialGradient(128, 48, 0, 128, 48, 128);
    fade.addColorStop(0, "#000");
    fade.addColorStop(1, "#0000");
    c.fillStyle = fade;
    c.fillRect(0, 0, 256, 96);
    return c.canvas;
}

export class Newsprint {
    private readonly grain = pulp();
    private readonly fold = crease();
    private readonly rand = randomStream(5791);

    draw(c: Drawing, width: number, height: number, path: Path2D) {
        const rand = this.rand;
        c.save();
        c.clip(path);
        if (this.grain) {
            c.fillStyle = this.grain;
            for (const [scale, opacity] of [
                [0.65, 0.78],
                [2, 0.32],
                [9, 0.32],
            ] as const) {
                c.save();
                c.globalAlpha = opacity;
                c.scale(scale, scale);
                c.translate(-rand() * tileSize, -rand() * tileSize);
                c.fillRect(
                    0,
                    0,
                    width / scale + tileSize,
                    height / scale + tileSize,
                );
                c.restore();
            }
        }
        // Small scraps rarely span a fold in the original newspaper.
        if (rand() < Math.min(0.65, width / 700)) {
            c.save();
            c.translate(
                width * (0.18 + rand() * 0.64),
                height * (0.5 + rand() * 0.24),
            );
            c.rotate(rand() * Math.PI);
            const length =
                Math.min(width, height * 1.6) * (0.55 + rand() * 0.5);
            const breadth = Math.min(32, length * 0.24);
            c.globalAlpha = 0.38 + rand() * 0.22;
            c.drawImage(this.fold, -length / 2, -breadth / 2, length, breadth);
            c.restore();
        }
        // The printed face tears back farther than the pale pulp below.
        c.translate(rand() * 3 - 1.5, -1.3);
        c.strokeStyle = "#fffdf1a8";
        c.lineJoin = "round";
        c.lineWidth = 2.2;
        c.stroke(path);
        c.restore();
    }
}
