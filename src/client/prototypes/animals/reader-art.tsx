import { type CSSProperties, createContext, use } from "react";
import { clamp, type Geometry } from "../../features/landing/rain/drawing";
import duck from "./duck.webp";
import smallDuck from "./duck-320.webp";
import goat from "./goat.webp";
import smallGoat from "./goat-320.webp";
import snail from "./snail.webp";
import smallSnail from "./snail-320.webp";

function artwork(small: string, src: string) {
    // Load the appropriate size for all three readers before the first switch.
    const sizes =
        "(max-width: 700px) or (max-aspect-ratio: 1/1) min(42vw, 18.3dvh), min(24vw, 31dvh)";
    const srcSet = `${small} 320w, ${src} 1024w`;
    const image = new Image();
    image.sizes = sizes;
    image.srcset = srcSet;
    return { src, srcSet, sizes };
}

// Measure the silhouette and newspaper in the original 1024 × 1536 artboards.
export const readers = [
    {
        name: "Goat",
        image: artwork(smallGoat, goat),
        alt: "A goat chewing a corner of the newspaper.",
        scale: 1,
        edge: 886,
        foot: 1526,
        paper: { x: 275, y: 438, width: 296, height: 288 },
    },
    {
        name: "Snail",
        image: artwork(smallSnail, snail),
        alt: "A snail reading through round glasses.",
        scale: 0.81,
        edge: 992,
        foot: 1490,
        paper: { x: 198, y: 560, width: 366, height: 366 },
    },
    {
        name: "Duck",
        image: artwork(smallDuck, duck),
        alt: "A duck wearing a folded newspaper hat.",
        scale: 0.97,
        edge: 890,
        foot: 1507,
        paper: { x: 298, y: 526, width: 340, height: 344 },
    },
] as const;

type Illustration = (typeof readers)[number];
export const Reader = createContext<Illustration>(readers[0]);

export function placeReader(g: Geometry, reader: Illustration) {
    // On short phones use the available height up to 150px before scaling down.
    const scale = g.portrait
        ? clamp(150 / g.rh, reader.scale, 1)
        : reader.scale;
    const rw = g.rw * scale;
    const rh = g.rh * scale;
    // Leave a gap by the umbrella pole and meet the reflection at the waterline.
    const rx = g.post - rw * (reader.edge / 1024 + 0.06);
    const ry = g.floor - rh * (reader.foot / 1536);
    const { x, y, width, height } = reader.paper;
    // Keep the handwritten hint above the two rows of controls on phones.
    const paperY = ry + rh * (y / 1536);
    const book = {
        x: rx + rw * (x / 1024),
        y: g.portrait ? Math.min(paperY, g.floor - 92) : paperY,
    };
    const style = {
        height: "100%",
        "--reader-x": `${rx}px`,
        "--reader-y": `${ry}px`,
        "--reader-width": `${rw}px`,
        "--page-x": `${(100 * x) / 1024}%`,
        "--page-y": `${(100 * y) / 1536}%`,
        "--page-width": `${(100 * width) / 1024}%`,
        "--page-height": `${(100 * height) / 1536}%`,
    } as CSSProperties;
    return { layout: { ...g, rx, ry, rw, rh, book }, style };
}

export function ReaderArt() {
    const { image, alt } = use(Reader);
    // The puddle reflects the same img throughout the life of the scene.
    return (
        <img
            {...image}
            alt={alt}
            width="1024"
            height="1536"
            draggable={false}
        />
    );
}
