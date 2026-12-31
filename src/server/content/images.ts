import parseSrcset from "parse-srcset";
import sanitizeHtml from "sanitize-html";
import {
    THUMBNAIL_HEIGHT,
    THUMBNAIL_WIDTH,
    thumbnailWidth,
} from "../../shared/thumbnail.js";

function safeHttpUrl(value: string, baseUrl?: string): string | null {
    try {
        const parsed = new URL(value, baseUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

export function imageThumbnailUrl(
    attributes: Record<string, string | undefined>,
    baseUrl?: string,
): string | null {
    const original = attributes.src
        ? safeHttpUrl(attributes.src, baseUrl)
        : null;
    if (attributes.src && !original) {
        return null;
    }
    const width = thumbnailWidth(
        Number(attributes.width),
        Number(attributes.height),
    );
    const candidates = parseSrcset(attributes.srcset ?? "")
        .map((candidate) => ({
            ...candidate,
            url: safeHttpUrl(candidate.url, baseUrl),
        }))
        .filter((candidate) => candidate.url !== null)
        .sort(
            (left, right) =>
                (left.w ?? left.d ?? 1) - (right.w ?? right.d ?? 1),
        );
    const suitable = candidates.find((candidate) =>
        candidate.w ? candidate.w >= width : (candidate.d ?? 1) >= 2,
    );
    return suitable?.url ?? original ?? candidates.at(-1)?.url ?? null;
}

export function firstSafeImageUrl(
    html: string | null,
    baseUrl?: string,
): string | null {
    if (!html) {
        return null;
    }
    let fullSize: string | null = null;
    let responsive: string | null = null;
    let unsized: string | null = null;
    let small: string | null = null;
    sanitizeHtml(html, {
        allowedTags: ["img"],
        allowedAttributes: { img: ["src", "srcset", "width", "height"] },
        transformTags: {
            img: (_tagName, attributes) => {
                if (!fullSize) {
                    const width = Number(attributes.width);
                    const height = Number(attributes.height);
                    if (
                        width >= THUMBNAIL_WIDTH &&
                        height >= THUMBNAIL_HEIGHT
                    ) {
                        fullSize = imageThumbnailUrl(attributes, baseUrl);
                    } else if (width > 0 && height > 0) {
                        small ??= imageThumbnailUrl(attributes, baseUrl);
                    } else if (attributes.srcset) {
                        responsive ??= imageThumbnailUrl(attributes, baseUrl);
                    } else {
                        unsized ??= imageThumbnailUrl(attributes, baseUrl);
                    }
                }
                return { tagName: "img", attribs: {} };
            },
        },
    });
    return fullSize ?? responsive ?? unsized ?? small;
}
