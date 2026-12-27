import {
    circle,
    clamp,
    context,
    type Drawing,
    type Geometry,
    ink,
    layer,
    lerp,
    line,
    oval,
    paper,
    polygon,
    randomStream,
    star,
    tau,
} from "./drawing";
import { interruptions } from "./edition";
export function grain(canvas: HTMLCanvasElement, g: Geometry) {
    const { w, h } = g;
    const c = context(canvas, w, h);
    const rand = randomStream(929);
    const tile = layer(290, 270);
    const dots = tile.createImageData(290, 270);
    const a = new Uint32Array(dots.data.buffer);
    for (let n = 0; n < a.length; n++) {
        const v = rand();
        const alpha =
            rand() ** 3 * (v > 0.47 ? 22 : 14) + (rand() < 0.0035 ? 50 : 0);
        a[n] = ((alpha | 0) << 24) + (v > 0.47 ? 0xdef2ff : 0x101715);
    }
    tile.putImageData(dots, 0, 0);
    const pattern = c.createPattern(tile.canvas, "repeat");
    if (!pattern) {
        return;
    }
    c.fillStyle = pattern;
    c.scale(0.72, 0.72);
    c.fillRect(0, 0, w / 0.72, h / 0.72);
    for (let i = 0; i < (w * h) / 700; i++) {
        const x = (rand() * w) / 0.72,
            y = (rand() * h) / 0.72;
        line(
            c,
            x,
            y,
            x + rand() * 5 - 2,
            y + rand() * 3 - 1,
            rand() + 0.4,
            rand() < 0.4 ? "#fffeee28" : "#151f1b18",
        );
    }
}
// Compose the cloud banks from concentric lines of movable type.
function spool(
    c: Drawing,
    cx: number,
    cy: number,
    r: number,
    variant: number,
    scale: number,
    random: () => number,
) {
    c.save();
    c.translate(cx, cy);
    c.rotate(random() * 0.12 - 0.06);
    const colors = [
        "#c9ceba",
        "#e4dfc6",
        "#a3ac9d",
        "#c5c6ae",
        "#828e80",
        "#555f53",
        "#394941",
    ];
    c.beginPath();
    c.arc(0, 0, r, 0, tau);
    c.fillStyle = ink;
    c.fill();
    c.clip();
    const lines = interruptions;
    const type = lines
        .slice(variant)
        .concat(lines.slice(0, variant))
        .join("  ·  ");
    let letter = 0;
    let dist = r;
    let i = 0;
    while (dist > Math.max(3, -cy * 0.65 - r * 0.1) && i < 160) {
        const size =
            (i % 5 === 3 ? 15 + random() * 5 : 7 + random() * 4) * scale;
        const broad = i % 5 === 3;
        const height = size * 1.23;
        const inverse = i % 7 === 4 || i % 11 === 6;
        const value = clamp(
            Math.round(i / 3 + random() * 2),
            0,
            colors.length - 1,
        );
        c.beginPath();
        c.arc(0, 0, dist, 0, tau);
        c.fillStyle = inverse ? ink : (colors[value] ?? ink);
        c.fill();
        c.strokeStyle = "#132a2355";
        c.lineWidth = 0.48 * scale;
        c.stroke();
        if (dist + cy + r * 0.09 > 0 && dist > height) {
            const base = dist - size * 0.87;
            const span = Math.acos(clamp((-cy - size * 2) / dist, 0, 1)) + 0.12;
            c.font =
                (broad ? "650 " : "") +
                size +
                "px " +
                (i % 3 === 0
                    ? "'IBM Plex Sans Variable', sans-serif"
                    : "Georgia, serif");
            c.fillStyle = inverse
                ? "#dbddc7"
                : value > 4
                  ? "#bbc5ac"
                  : "#28342fe3";
            c.textBaseline = "alphabetic";
            c.save();
            c.rotate(-span);
            const advances = new Map<string, number>();
            let angle = span;
            while (angle > -span) {
                const glyph = type.charAt(letter++ % type.length);
                c.save();
                c.translate(0, base);
                c.rotate(Math.PI);
                c.fillText(glyph, 0, 0);
                c.restore();
                let width = advances.get(glyph);
                if (width === undefined) {
                    width = (c.measureText(glyph).width + size * 0.03) / base;
                    advances.set(glyph, width);
                }
                c.rotate(width);
                angle -= width;
            }
            c.restore();
        }
        dist -= height;
        i++;
    }
    c.restore();
}
export function daySky(c: Drawing, g: Geometry) {
    const { w, h, portrait } = g;

    const rand = randomStream(1555);
    c.fillStyle = paper;
    c.fillRect(0, 0, w, h);
    const wash = c.createLinearGradient(0, 0, 0, g.floor);
    wash.addColorStop(0, "#2d4d456b");
    wash.addColorStop(0.28, "#77918314");
    wash.addColorStop(0.61, "#fff9e50b");
    wash.addColorStop(1, "#faf1d680");
    c.fillStyle = wash;
    c.fillRect(0, 0, w, h);
    const scale = clamp(Math.min(g.h / 835, w / 1190), 0.67, 1.85);
    const banks: [number, number, number][] = portrait
        ? [
              [0.49, 0.22, 0.042],
              [0.76, 0.262, 0.064],
              [1, 0.25, 0.104],
              [0.27, 0.241, 0.077],
              [0.04, 0.217, 0.112],
          ]
        : [
              [0.47, 0.208, 0.064],
              [0.61, 0.14, 0.088],
              [0.28, 0.157, 0.082],
              [0.785, 0.17, 0.138],
              [0.055, 0.16, 0.19],
              [0.179, 0.129, 0.143],
              [0.98, 0.165, 0.22],
              [0.872, 0.102, 0.164],
          ];
    const cloud = new Float32Array(w + 1);
    for (const [j, [x, r, b]] of banks.entries()) {
        const radius = Math.max(w * r, h * b * 1.22);
        const cx = x * w,
            cy = h * b * (portrait ? 0.92 : 0.83) - radius;
        spool(c, cx, cy, radius, j, scale, rand);
        for (
            let i = Math.max(0, Math.floor(cx - radius));
            i <= Math.min(w, cx + radius);
            i++
        ) {
            cloud[i] = Math.max(
                cloud[i] ?? 0,
                cy + Math.sqrt(Math.max(0, radius ** 2 - (i - cx) ** 2)),
            );
        }
    }
    const shade = c.createLinearGradient(0, 0, 0, h * 0.22);
    shade.addColorStop(0, "#1325202b");
    shade.addColorStop(1, "#13252000");
    c.fillStyle = shade;
    c.fillRect(0, 0, w, h * 0.22);
    return cloud;
}

// Keep the join between rain and shelter inside the cloth, even as the
// top dips and the scalloped hem follows it. Both layers use this cut.
export function shelter({ x, R, rim, depth, floor }: Geometry) {
    const path = new Path2D();
    const shoulder = R * 0.7;
    const rise = rim - depth * 0.62;
    path.moveTo(x - R, floor);
    path.lineTo(x - R, rim);
    path.bezierCurveTo(x - shoulder, rise, x + shoulder, rise, x + R, rim);
    path.lineTo(x + R, floor);
    return path;
}

// Drawing, spawning and catching a headline share the same upper boundary.
export function rainMask(g: Geometry, cloud: Float32Array | null) {
    const { w } = g;
    const mask = shelter(g);
    mask.lineTo(w, g.floor);
    if (cloud) {
        for (let i = w; i >= 0; i--) {
            mask.lineTo(i, (cloud[i] ?? 0) - 1);
        }
    } else {
        mask.lineTo(w, 0);
        mask.lineTo(0, 0);
    }
    mask.lineTo(0, g.floor);
    mask.closePath();
    return mask;
}

export function nightSky(c: Drawing, g: Geometry) {
    const { w, h, x, R, floor, s, portrait } = g;

    const rand = randomStream(879),
        gold = "#ffdc8a";
    c.fillStyle = "#122040";
    c.fillRect(0, 0, w, h);
    const wash = c.createLinearGradient(0, 0, 0, floor);
    wash.addColorStop(0, "#0c1631");
    wash.addColorStop(0.58, "#214790");
    wash.addColorStop(1, "#456498");
    c.fillStyle = wash;
    c.fillRect(0, 0, w, floor + 5);
    // Thin, nearly invisible parallels in the night sky.
    const mx = w * (portrait ? 0.18 : 0.104),
        my = h * (portrait ? 0.106 : 0.152),
        moon = portrait ? Math.min(w * 0.06, h * 0.04) : h * 0.061;
    for (let i = 0; i < 58; i++) {
        c.strokeStyle = i % 4 ? "#efdab216" : "#efd4ab2f";
        c.lineWidth = 0.68 * s;
        c.beginPath();
        c.arc(mx, my, moon * (1 + i * 0.265), 0, tau);
        c.stroke();
    }
    for (let i = 0; i < (w * h) / 722; i++) {
        const a = rand() * w,
            b = rand() * floor;
        c.globalAlpha = rand() * 0.83 + 0.12;
        if (i % 13 === 0) {
            star(c, a, b, (2 + rand() * 5.4) * s, gold);
        } else {
            circle(
                c,
                a,
                b,
                (rand() ** 3 * 1.1 + 0.33) * s,
                rand() < 0.52 ? "#fff4d5" : "#88abfe",
            );
        }
    }
    c.globalAlpha = 1;
    for (let i = 1; i < 5; i++) {
        c.strokeStyle = "#ffdc8a44";
        c.lineWidth = 0.75 * s;
        c.beginPath();
        c.arc(mx, my, moon * (1.025 + i * 0.051), 0, tau);
        c.stroke();
    }
    circle(c, mx, my, moon, gold);
    circle(c, mx + moon * 0.338, my - moon * 0.175, moon * 0.841, "#101e3e");
    star(c, mx + moon * 0.58, my + moon * 0.04, moon * 0.18, gold);
    for (let i = 0; i < 96; i++) {
        const theta = rand() * tau,
            distance = rand() * moon,
            j = mx + Math.cos(theta) * distance,
            k = my + Math.sin(theta) * distance;
        if (
            Math.hypot(j - mx - moon * 0.338, k - my + moon * 0.175) >
            moon * 0.84
        ) {
            circle(c, j, k, rand() * 1.7 * s, "#7c432e41");
        }
    }
    // An engraved city at the edge of the pool.
    for (let layer = 0; layer < 3; layer++) {
        const silhouette = ["#223d74", "#192e55", "#0c1833"][layer] ?? ink;
        let bx = -8;
        while (bx < w) {
            const bw = (13 + rand() * 27) * s,
                bh = (18 + rand() ** 1.5 * 104) * s * (1 - layer * 0.25),
                y = floor - bh;
            const roof = (7 + rand() * 13) * s;
            c.fillStyle = silhouette;
            c.fillRect(bx, y, bw + 1, bh + 1);
            if (rand() < 0.74) {
                polygon(
                    c,
                    [
                        [bx, y + 1],
                        [bx + bw * 0.48, y - roof],
                        [bx + bw, y + 1],
                    ],
                    silhouette,
                );
            }
            c.fillRect(bx + bw * 0.18, y - roof, 4 * s, roof);
            if (rand() < 0.36) {
                const a = bx + bw * 0.62;
                line(c, a, y, a, y - roof - 19 * s, s, silhouette);
                line(
                    c,
                    a - 6 * s,
                    y - roof - 12 * s,
                    a + 6 * s,
                    y - roof - 12 * s,
                    s,
                    silhouette,
                );
            }
            for (let j = bx + 5 * s; j < bx + bw - 4 * s; j += 7 * s) {
                for (let k = y + 5 * s; k < floor - 4 * s; k += 10 * s) {
                    c.fillStyle = rand() < 0.24 ? gold : "#253d62";
                    c.globalAlpha = rand() * 0.75 + 0.18;
                    c.fillRect(j, k, 2.4 * s, 4 * s);
                }
            }
            c.globalAlpha = 1;
            bx += bw - 0.6;
        }
    }
    for (let i = 0; i < 90; i++) {
        const d = rand() * (h - floor);
        const xx =
            rand() < 0.5
                ? mx + (rand() - 0.5) * (32 + d * 0.84) * s
                : w * (0.87 + rand() * 0.13);
        if (Math.abs(xx - x) > R) {
            oval(
                c,
                xx,
                floor + d,
                (1 + rand() * 18) * s,
                0.33 + rand(),
                rand() < 0.45 ? "#ffcd7194" : "#81aaff94",
            );
        }
    }
}
// The last story changes the same plate into a coastal morning.
export function morningSky(c: Drawing, g: Geometry) {
    const { w, h, x, R, rim, top, floor, s, portrait } = g;

    const rand = randomStream(937);
    const sky = c.createLinearGradient(0, 0, 0, floor);
    sky.addColorStop(0, "#5998b6");
    sky.addColorStop(0.31, "#abd4d6");
    sky.addColorStop(0.88, "#ffe8b5");
    sky.addColorStop(1, "#e1ba76");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    const sx = portrait ? w * 0.2 : w * 0.108,
        sy = h * (portrait ? 0.099 : 0.188);
    const sun = Math.min(w * 0.06, h * 0.08);
    for (let i = 0; i < 165; i++) {
        const a = rand() * tau,
            dx = Math.cos(a),
            dy = Math.sin(a);
        const start = sun * (1.07 + rand() ** 3 * 0.42),
            l = w * rand();
        line(
            c,
            sx + dx * start,
            sy + dy * start,
            sx + dx * (start + l),
            sy + dy * (start + l),
            s * (rand() + 0.32),
            "#fff4c285",
        );
    }
    circle(c, sx, sy, sun, "#ef6637");
    for (let j = 0; j < 90; j++) {
        const dy = (rand() * 2 - 1) * sun * 0.98;
        const chord = Math.sqrt(sun * sun - dy * dy);
        line(
            c,
            sx - chord,
            sy + dy,
            sx + chord,
            sy + dy,
            0.65 * s,
            rand() < 0.52 ? "#ffcd925b" : "#cb422533",
        );
    }
    for (const [x0, y0, scale] of [
        [0.06, 0.245, 0.89],
        [0.28, 0.071, 0.51],
        [0.72, 0.1, 0.78],
        [0.95, 0.29, 1.3],
        [0.03, 0.62, 0.86],
        [0.91, 0.54, 0.7],
    ] as const) {
        const cloudW = scale * w * 0.166;
        const xx = x0 * w,
            yy = y0 * h;
        for (let i = 0; i < 82; i++) {
            const dx = (rand() + rand() - 1) * cloudW;
            const a = 1 - Math.abs(dx) / cloudW;
            const r = rand() ** 2 * a * cloudW * 0.117;
            const y = yy - rand() ** 2 * a * cloudW * 0.19;
            oval(c, xx + dx, y, r * 1.65, r, "#fffae985");
            oval(
                c,
                xx + dx,
                yy + rand() * 6 * s,
                r * 3.7 + 0.3,
                0.23 + rand() * s,
                "#fff9e8ac",
            );
        }
    }
    const sea = floor - h * 0.084;
    for (let j = 0; j < 2; j++) {
        c.beginPath();
        c.moveTo(0, floor);
        for (let i = 0; i < w + 2; i += 2) {
            const offset =
                11 * Math.sin(i * 0.05 + j) +
                6 * Math.cos(i * 0.088) +
                26 * Math.sin(i * 0.015 + j * 2) +
                42;
            c.lineTo(i, sea - (offset * (1 - j * 0.43) + rand() * 5) * s);
        }
        c.lineTo(w, floor);
        c.fillStyle = j ? "#3d6261" : "#78968a";
        c.fill();
    }
    c.fillStyle = "#53899b";
    c.fillRect(0, sea, w, h - sea);
    for (let j = 0; j < 510; j++) {
        const y = lerp(sea, h, rand() ** 1.25);
        oval(
            c,
            rand() * w,
            y,
            (rand() ** 2 * 53 + 2) * s,
            (rand() * 0.77 + 0.3) * s,
            rand() < 0.55 ? "#ebf2da8c" : "#28496898",
        );
        if (j % 2 === 0) {
            oval(
                c,
                sx + (rand() + rand() - 1) * w * 0.077,
                y,
                rand() ** 2 * 31 * s,
                0.25 + rand(),
                rand() < 0.35 ? "#ffd5a1dd" : "#ffeba0b4",
            );
        }
    }
    for (const [a, b, k] of [
        [0.27, 0.125, 1],
        [0.31, 0.1, 0.54],
        [0.87, 0.18, 0.88],
        [0.911, 0.134, 0.65],
        [0.947, 0.245, 1.31],
    ] as const) {
        c.save();
        c.translate(a * w, b * h);
        c.scale(k * s, k * s);
        c.beginPath();
        c.moveTo(-14, -3);
        c.quadraticCurveTo(-3, -8, 0, 0);
        c.quadraticCurveTo(9, -9, 16, -7);
        c.quadraticCurveTo(6, -2, 0, 3);
        c.closePath();
        c.fillStyle = ink;
        c.fill();
        c.restore();
    }
    c.beginPath();
    c.moveTo(x - R, rim);
    c.lineTo(x, top + 6);
    c.lineTo(x + R, rim);
    for (let y = rim; y <= h + 1; y += 1) {
        c.lineTo(x + R + rand() * (y < floor ? 1.1 : 42) * s, y);
    }
    c.lineTo(x - R, h + 1);
    for (let y = h; y >= rim; y--) {
        c.lineTo(x - R - rand() * (y < floor ? 1.1 : 42) * s, y);
    }
    c.fillStyle = paper;
    c.fill();
}
