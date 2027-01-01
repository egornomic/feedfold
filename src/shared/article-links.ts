export function parseHttpUrl(
    value: string | null | undefined,
    baseUrl?: string,
): URL | null {
    if (!value) {
        return null;
    }
    const url = URL.parse(value, baseUrl);
    return url?.protocol === "http:" || url?.protocol === "https:" ? url : null;
}

interface TextLink {
    href: string;
    label: string;
    start: number;
    end: number;
    text: string;
}

export function extractHttpLinks(text: string): TextLink[] {
    const links: TextLink[] = [];
    const pattern = /https?:\/\/[^\s<>"']+/giu;
    let previousMatchEnd = 0;

    for (const match of text.matchAll(pattern)) {
        const start = match.index;
        const rawText = match[0];
        const linkText = rawText.replace(/[.,;!?]+$/u, "");
        const context = text.slice(previousMatchEnd, start).trim();
        const explicitLabel =
            /(?:^|[.!?]\s+)([\p{L}\p{N}][\p{L}\p{N} _+#&/-]{0,39}):$/u.exec(
                context,
            )?.[1];
        previousMatchEnd = start + rawText.length;

        const url = parseHttpUrl(linkText);
        if (url) {
            links.push({
                href: url.href,
                label: explicitLabel ?? url.hostname.replace(/^www\./, ""),
                start,
                end: start + linkText.length,
                text: linkText,
            });
        }
    }

    return links;
}
