import type { Article } from "../../shared/types.js";
import { NITTER_HOSTS, xTimeline } from "../../shared/x.js";

// These mirrors serve RSS but ask for human verification on status pages.
export const RSS_ONLY = [
    "https://nitter.netbub.com",
    "https://shitter.privacy2026.st",
];

function instanceOrigin(value: string) {
    const url = URL.parse(value.trim());
    if (
        !url ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
    ) {
        throw new Error(
            "NITTER_BASE_URLS must contain comma-separated HTTP(S) origins without paths or credentials.",
        );
    }
    return url.origin;
}

function readInstances(config: string | undefined) {
    const urls = config?.trim()
        ? [...new Set(config.split(",").map(instanceOrigin))]
        : [...RSS_ONLY, "https://xcopy.uk"];
    const hosts = new Set(NITTER_HOSTS);
    for (const url of urls) {
        hosts.add(new URL(url).host);
    }
    return { config, urls, hosts };
}

let instances: ReturnType<typeof readInstances> | undefined;

export function nitterConfig() {
    const config = process.env.NITTER_BASE_URLS;
    if (!instances || instances.config !== config) {
        instances = readInstances(config);
    }
    return instances;
}

export function xSubscription(value: string | URL) {
    return xTimeline(value, nitterConfig().hosts);
}

export function nitterTimelineUrl(
    feedUrl: string,
    baseUrl = nitterConfig().urls[0],
): string {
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
                const name = host.toLowerCase();
                if (name !== instanceHost && !nitterConfig().hosts.has(name)) {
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
    if (
        url.host !== new URL(instanceUrl).host &&
        !nitterConfig().hosts.has(url.host)
    ) {
        return url.href;
    }
    return xLinkTarget(url.pathname + url.search + url.hash);
}

// Ordinary feeds can also link to a post, or quote the URL in their text.
export function publicArticleFields(
    article: Pick<Article, "title" | "url" | "author" | "summary" | "imageUrl">,
) {
    return {
        title: publicXLinks(article.title),
        url: publicXLinks(article.url),
        author: publicXLinks(article.author),
        summary: publicXLinks(article.summary),
        imageUrl: publicXLinks(article.imageUrl),
    };
}
