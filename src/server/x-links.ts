import { NITTER_HOSTS } from "../shared/x.js";
import type { ParsedArticle } from "./features/shared.js";

// These mirrors serve RSS but ask for human verification on status pages.
export const RSS_ONLY: [string, ...string[]] = [
    "https://nitter.netbub.com",
    "https://shitter.privacy2026.st",
];
const DEFAULT_NITTER_BASE_URLS: [string, ...string[]] = [
    ...RSS_ONLY,
    "https://xcopy.uk",
];

export function nitterBaseUrls(
    value = process.env.NITTER_BASE_URLS,
): [string, ...string[]] {
    if (!value?.trim()) {
        return [...DEFAULT_NITTER_BASE_URLS];
    }
    return [
        ...new Set(
            value.split(",").map((entry) => {
                const message =
                    "NITTER_BASE_URLS must contain comma-separated " +
                    "HTTP(S) origins without paths or credentials.";
                if (!URL.canParse(entry.trim())) {
                    throw new Error(message);
                }
                const url = new URL(entry.trim());
                if (
                    !["http:", "https:"].includes(url.protocol) ||
                    url.username ||
                    url.password ||
                    url.pathname !== "/" ||
                    url.search ||
                    url.hash
                ) {
                    throw new Error(message);
                }
                return url.origin;
            }),
        ),
    ] as [string, ...string[]];
}

export function nitterTimelineUrl(feedUrl: string, baseUrl: string): string {
    const url = new URL(feedUrl);
    return new URL(`${url.pathname}${url.search}`, baseUrl).toString();
}

function xLinkTarget(path: string) {
    // Nitter proxies both media and ordinary links shortened by X.
    if (path.startsWith("/t.co/")) {
        return `https://${path.slice(1)}`;
    }
    if (path.startsWith("/pic/")) {
        const encoded = path.slice("/pic/".length).replace(/^orig\//, "");
        let image = encoded;
        // A shortened link label can end halfway through an escape.
        try {
            image = decodeURIComponent(encoded);
        } catch {
            return `https://pbs.twimg.com/${encoded}`;
        }
        if (/^(?:video|pbs)\.twimg\.com\//.test(image)) {
            return new URL(`https://${image}`).href;
        }
        const origin = image.startsWith("tweet_video/") ? "video" : "pbs";
        return new URL(`https://${origin}.twimg.com/${image}`).href;
    }
    return (
        "https://x.com" +
        path
            .replace(/^\/(\w+)(?:\/with_replies)?\/rss(?=$|[?#])/, "/$1")
            .replace(/^\/(\w+\/(?:media|search))\/rss(?=$|[?#])/, "/$1")
            .replace(/^\/search\?f=tweets&(?:amp;)?q=/, "/search?q=")
    );
}

let configured: string | undefined;
let hosts = NITTER_HOSTS;
function isMirror(host: string) {
    const current = process.env.NITTER_BASE_URLS;
    if (current !== configured) {
        configured = current;
        hosts = new Set([
            ...NITTER_HOSTS,
            ...nitterBaseUrls().map((base) => new URL(base).host),
        ]);
    }
    return hosts.has(host);
}

// Keep links in captions, summaries and copied text consistent with the
// addresses in anchors. Leave unrelated domains and descriptive labels alone.
export function publicXLinks(value: string, instanceHost?: string): string;
export function publicXLinks(
    value: string | null,
    instanceHost?: string,
): string | null;
export function publicXLinks(value: string | null, instanceHost?: string) {
    return (
        value?.replace(
            /(?<![\w./@-])((?:https?:)?\/\/)?((?:[\w-]+\.)+[\w-]+(?::\d+)?|[\w-]+:\d+)(\/[^\s"'<>`]*)?/gi,
            (token, prefix, host: string, path = "") => {
                if (
                    host.toLowerCase() !== instanceHost &&
                    !isMirror(host.toLowerCase())
                ) {
                    return token;
                }
                const target = xLinkTarget(path);
                return prefix ? target : target.slice("https://".length);
            },
        ) ?? null
    );
}

export function xContentUrl(value: string | null, instanceUrl: string) {
    if (!value) {
        return value;
    }
    const url = URL.parse(value, instanceUrl);
    if (!url) {
        return value;
    }
    if (url.host !== new URL(instanceUrl).host && !isMirror(url.host)) {
        return url.href;
    }
    return xLinkTarget(url.pathname + url.search + url.hash);
}

// Ordinary feeds can also link to a post, or quote the URL in their text.
export function publicArticle(article: ParsedArticle): ParsedArticle {
    return {
        ...article,
        title: publicXLinks(article.title),
        url: publicXLinks(article.url),
        author: publicXLinks(article.author),
        summary: publicXLinks(article.summary),
        imageUrl: publicXLinks(article.imageUrl),
    };
}
