import { preload } from "react-dom";
import small from "/legal/reader-320.webp?url";
import full from "./assets/reader.webp";
import medium from "./assets/reader-512.webp";
import large from "./assets/reader-704.webp";

const srcSet = `${small} 320w, ${medium} 512w, ${large} 704w, ${full} 1024w`;
// The figure scales with the scene height, capped by the umbrella width.
const sizes =
    "(max-width: 700px) or (max-aspect-ratio: 1/1) min(42vw, max(86px, 18.3dvh)), min(24vw, max(188px, 31dvh))";

export function ReaderArt() {
    // Start the image during render. An earlier preload competes with the
    // scripts that show the sign-in button on slow connections.
    preload(full, {
        as: "image",
        imageSrcSet: srcSet,
        imageSizes: sizes,
        fetchPriority: "high",
    });
    return (
        <img
            alt=""
            sizes={sizes}
            srcSet={srcSet}
            src={full}
            width="1024"
            height="1536"
            draggable={false}
            fetchPriority="high"
        />
    );
}
