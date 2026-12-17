// The magazine crop is 154 × 120 CSS pixels; preserve detail at 2× density.
export function thumbnailWidth(width = 0, height = 0): number {
    return width > 0 && height > 0
        ? Math.ceil(Math.max(308, (240 * width) / height))
        : 480;
}

// Request a smaller copy only from hosts that support resizing these URLs.
export function sizedImageUrl(value: string, width: number): string {
    if (!URL.canParse(value)) {
        return value;
    }
    const url = new URL(value);
    if (
        url.hostname.endsWith(".wordpress.com") &&
        url.pathname.startsWith("/wp-content/uploads/") &&
        !url.search &&
        /\.(jpe?g|png)$/i.test(url.pathname)
    ) {
        url.searchParams.set("w", String(width));
        // WordPress otherwise returns lossless WebP even for a small JPEG.
        url.searchParams.set("quality", "80");
        return url.href;
    }
    if (
        url.hostname === "assets.buttondown.email" &&
        url.pathname.startsWith("/images/") &&
        url.searchParams.get("fit") === "max" &&
        Number(url.searchParams.get("w")) > width
    ) {
        url.searchParams.set("w", String(width));
        return url.href;
    }
    return value;
}

export function thumbnailUrl(value: string): string {
    if (!URL.canParse(value)) {
        return value;
    }
    const url = new URL(value);

    if (
        url.hostname === "substackcdn.com" &&
        url.pathname.startsWith("/image/fetch/")
    ) {
        const dimensions = url.pathname.match(/_(\d+)x(\d+)\.[a-z]+$/i);
        const width = thumbnailWidth(
            Number(dimensions?.[1]),
            Number(dimensions?.[2]),
        );
        return value.replace(/\bw_(\d+)/, (match, current: string) =>
            Number(current) > width ? `w_${width}` : match,
        );
    }

    if (
        ["miro.medium.com", "cdn-images-1.medium.com"].includes(url.hostname) &&
        url.pathname.startsWith("/max/")
    ) {
        return value.replace(/\/max\/(\d+)\//, (match, current: string) =>
            Number(current) > 480 ? "/max/480/" : match,
        );
    }

    if (
        url.hostname === "ourworldindata.org" &&
        url.pathname.includes("/imagedelivery/")
    ) {
        return value.replace(/\/w=(\d+)$/, (match, current: string) =>
            Number(current) > 480 ? "/w=480" : match,
        );
    }

    if (
        url.hostname === "i.imgur.com" &&
        /^\/[a-zA-Z0-9]{7}\.(?:jpe?g|png)$/i.test(url.pathname)
    ) {
        url.pathname = url.pathname.replace(".", "m.");
        return url.href;
    }

    // YouTube serves the same images from i1–i4 shards; one host shares one connection.
    if (/^i\d\.ytimg\.com$/.test(url.hostname)) {
        url.hostname = "i.ytimg.com";
        return url.toString();
    }

    return sizedImageUrl(value, 320);
}
