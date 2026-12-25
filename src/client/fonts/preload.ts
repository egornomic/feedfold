import { preload } from "react-dom";
import operators from "./KaTeX_Main-Regular-core.woff2?no-inline";
import variables from "./KaTeX_Math-Italic-core.woff2?no-inline";

const font = {
    as: "font",
    type: "font/woff2",
    crossOrigin: "anonymous",
} as const;

export function preloadMathFonts(source: string) {
    preload(operators, font);
    // A numeric expression needs only the upright face.
    const expression = source.split(/\$\$|\\[()[\]]/, 2)[1];
    if (!expression || /\p{Letter}/u.test(expression)) {
        preload(variables, font);
    }
}
