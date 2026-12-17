import { sizedImageUrl, thumbnailUrl } from "../../../../shared/thumbnail.js";
import { appUrl } from "../../../api/api.js";

export function articleImageUrl(value: string): string {
    return value.startsWith("/api/") ? appUrl(value) : value;
}

export function articleThumbnailUrl(value: string): string {
    return articleImageUrl(thumbnailUrl(value));
}

export function readingImageUrl(image: HTMLImageElement): string {
    if (image.srcset || image.closest("picture")) {
        return image.src;
    }
    const width = Math.min(Number(image.getAttribute("width")) || 768, 768);
    return sizedImageUrl(
        image.dataset.originalSrc || image.src,
        Math.ceil(width * window.devicePixelRatio),
    );
}
