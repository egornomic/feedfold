import { assert } from "../../../../shared/assert";
export type Drawing = CanvasRenderingContext2D;
export type Point = { x: number; y: number };
export const tau = Math.PI * 2;
// Bound the integration step for both the fabric and the type it carries.
export const physicsHz = 120;
export const clamp = (x: number, lo = 0, hi = 1) =>
    Math.max(lo, Math.min(x, hi));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const easeInOut = (t: number) =>
    0.5 - 0.5 * Math.cos(Math.PI * clamp(t));
export const smoothstep = (t: number) => t * t * (3 - 2 * t);
export const ink = "#101e1c",
    paper = "#f8f2df",
    blue = "#1748bf";
export function randomStream(seed: number) {
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
}
export function context(
    canvas: HTMLCanvasElement,
    w: number,
    h: number,
    dpr = 1,
) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const c = canvas.getContext("2d");
    assert(c, "The drawing surface is unavailable.");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return c;
}
export function layer(w: number, h: number, scale = 1) {
    return context(document.createElement("canvas"), w, h, scale);
}
export function texture(w: number, h: number, pixel: () => number) {
    const c = layer(w, h);
    const image = c.createImageData(w, h);
    const pixels = new Uint32Array(image.data.buffer);
    for (let i = 0; i < pixels.length; i++) {
        pixels[i] = pixel();
    }
    c.putImageData(image, 0, 0);
    return c;
}

export function gradient(
    c: Drawing,
    from: number,
    to: number,
    stops: [number, string][],
) {
    const fill = c.createLinearGradient(0, from, 0, to);
    for (const [at, color] of stops) {
        fill.addColorStop(at, color);
    }
    return fill;
}

export function geometry(
    w: number,
    h: number,
    portrait: boolean,
    devicePixelRatio: number,
    layout?: { top: number; bottom: number; right: number },
) {
    const dpr = Math.min(devicePixelRatio, 2, Math.sqrt(6000000 / (w * h)));
    const x = w * 0.5;
    const coverRadius = portrait
        ? w * 0.426
        : Math.min(w * (w / h < 1.38 ? 0.415 : 0.374), h * 0.72);
    const R = layout
        ? Math.max(coverRadius, Math.min(w * (portrait ? 0.49 : 0.408), 510))
        : coverRadius;
    const sideWidth = Math.max(15, (x - R) * 0.58);
    const u = Math.min(w / 1280, h / 800),
        s = clamp(u, 0.72, 1.9);
    // Keep the original framing wherever it fits. On phones the reader
    // stands below the form instead of next to it.
    let floor = h * (portrait ? 0.911 : 0.876);
    let rim =
        h *
        (portrait
            ? clamp(0.226 + (h - 660) * 0.000062, 0.218, 0.255)
            : clamp(0.318 + (h - 620) * 0.0001, 0.318, 0.362));
    let depth = portrait
        ? Math.min(h * 0.111, w * 0.224)
        : Math.min(h * 0.163, R * 0.38);
    if (layout) {
        floor = Math.max(floor, h - layout.bottom * (portrait ? 0.3 : 0.78));
        rim = Math.min(rim, layout.top - 12);
        depth = Math.min(depth, rim * 0.57, rim - 39 * s);
    }
    const top = rim - depth;
    // The top edge of the canopy doubles as its collision surface.
    const heightAt = (at: number) => {
        const f = Math.abs((at - x) / R);
        return rim - depth * Math.max(0, 1 - f * f) ** 0.79;
    };
    const hems = [-1, -0.77, -0.49, -0.166, 0.166, 0.49, 0.77, 1];
    const ribs = hems.map((f) => x + R * f);
    const narrow = layout && portrait;
    const post = x + R * (narrow ? 0.958 : portrait ? 0.933 : 0.876);
    let rh = portrait
        ? Math.min(
              h * clamp(0.239 + (h - 640) * 0.00016, 0.226, 0.275),
              w * 0.62,
          )
        : Math.min(h * 0.462, R * 0.865);
    if (layout) {
        const clearance = portrait
            ? layout.bottom - (h - floor) - 6
            : (post - layout.right - 12) * 1.65;
        rh = Math.min(rh, clearance);
    }
    const rw = (rh * 2) / 3;
    const rx = post - rw * (portrait ? 0.88 : 0.878);
    const ry = floor - rh * 0.996;
    const book = { x: rx + rw * 0.272, y: ry + rh * 0.243 };
    const cordX = x - R * (narrow ? 0.96 : portrait ? 0.917 : 0.84);
    const cordY = rim + (narrow ? 44 : portrait ? h * 0.102 : h * 0.16);
    return {
        layout,
        w,
        h,
        x,
        R,
        sideWidth,
        rim,
        top,
        depth,
        floor,
        s,
        dpr,
        post,
        rh,
        rw,
        rx,
        ry,
        book,
        cordX,
        cordY,
        portrait,
        ribs,
        heightAt,
    };
}
export type Geometry = ReturnType<typeof geometry>;

export function place(scene: HTMLElement, g: Geometry) {
    const { w, x, R, floor, rx, ry, rw, rim, portrait, h, cordX, cordY } = g;
    const margin = portrait ? Math.max(w * 0.166, 53) : x - R * 0.654;
    const width = portrait
        ? Math.min(w - margin - w * 0.142, w * 0.72)
        : rx - margin + rw * 0.046;
    const center = portrait
        ? rim + (ry - rim) * 0.502
        : (rim + floor) * 0.5 - clamp((932 - h) * 0.065, 0, 17);
    const values = {
        "reader-x": rx,
        "reader-y": ry,
        "reader-width": rw,
        "copy-x": margin,
        "copy-y": center,
        "copy-width": width,
        "tools-x": portrait ? margin - 12 : x - R * 0.855,
        floor,
        "cord-x": cordX,
        "cord-y": cordY,
        "canopy-left": x - R,
        "canopy-width": 2 * R,
        rim,
    };
    for (const [name, n] of Object.entries(values)) {
        scene.style.setProperty(`--${name}`, `${n}px`);
    }
}
export function circle(
    c: Drawing,
    x: number,
    y: number,
    r: number,
    color: string,
) {
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    c.fillStyle = color;
    c.fill();
}
export function oval(
    c: Drawing,
    x: number,
    y: number,
    a: number,
    b: number,
    color: string,
) {
    c.beginPath();
    c.ellipse(x, y, a, b, 0, 0, tau);
    c.fillStyle = color;
    c.fill();
}
export function line(
    c: Drawing,
    a: number,
    b: number,
    x: number,
    y: number,
    width: number,
    color: string,
) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(a, b);
    c.lineTo(x, y);
    c.stroke();
}
export function polygon(
    c: Drawing,
    color: string,
    ...points: [number, number][]
) {
    c.beginPath();
    for (const [x, y] of points) {
        c.lineTo(x, y);
    }
    c.closePath();
    c.fillStyle = color;
    c.fill();
}
export function star(
    c: Drawing,
    x: number,
    y: number,
    r: number,
    color: string,
) {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(x, y - r);
    c.quadraticCurveTo(x, y, x + r * 0.75, y);
    c.quadraticCurveTo(x, y, x, y + r);
    c.quadraticCurveTo(x, y, x - r * 0.75, y);
    c.quadraticCurveTo(x, y, x, y - r);
    c.fill();
}
