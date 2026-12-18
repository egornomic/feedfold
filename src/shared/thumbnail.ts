// The magazine crop is 154 × 120 CSS pixels; preserve detail at 2× density.
export function thumbnailWidth(width = 0, height = 0): number {
    return width > 0 && height > 0
        ? Math.ceil(Math.max(308, (240 * width) / height))
        : 480;
}
