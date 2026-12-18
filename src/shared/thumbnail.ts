export const THUMBNAIL_WIDTH = 154;
export const THUMBNAIL_HEIGHT = 120;

// Keep enough detail for a 2× display after cropping.
export function thumbnailWidth(width = 0, height = 0): number {
    if (width > 0 && height > 0) {
        const scaledWidth = (THUMBNAIL_HEIGHT * width) / height;
        return Math.ceil(2 * Math.max(THUMBNAIL_WIDTH, scaledWidth));
    }
    return 480;
}
