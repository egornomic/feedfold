import type { Article } from "../../shared/types.js";
import { NITTER_HOSTS, xTimeline } from "../../shared/x.js";

// These mirrors serve RSS but ask for human verification on status pages.
const RSS_ONLY = [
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

// Take one snapshot when opening a library. The same origins identify
// incoming posts, determine where to fetch them and supply portable RSS links.
export class XMirrors {
    readonly urls: readonly string[];
    private readonly hosts = new Set(NITTER_HOSTS);

    constructor(origins?: string) {
        this.urls = origins?.trim()
            ? [...new Set(origins.split(",").map(instanceOrigin))]
            : [...RSS_ONLY, "https://xcopy.uk"];
        for (const url of this.urls) {
            this.hosts.add(new URL(url).host);
        }
    }

    static configured() {
        return new XMirrors(process.env.NITTER_BASE_URLS);
    }

    get threadUrls() {
        return this.urls.filter((url) => !RSS_ONLY.includes(url));
    }

    timeline(value: string | URL) {
        return xTimeline(value, this.hosts);
    }

    rssUrl(feedUrl: string, baseUrl = this.urls[0]) {
        const url = new URL(feedUrl);
        return new URL(`${url.pathname}${url.search}`, baseUrl).toString();
    }

    // Keep links in captions, summaries and copied text consistent with the
    // addresses in anchors. Leave unrelated domains and descriptive labels alone.
    publicLinks(value: string, instanceHost?: string): string;
    publicLinks(value: string | null, instanceHost?: string): string | null;
    publicLinks(value: string | null, instanceHost?: string) {
        return (
            value?.replace(
                /(?<![\w./@-])((?:https?:)?\/\/)?((?:[\w-]+\.)+[\w-]+(?::\d+)?|[\w-]+:\d+)(\/[^\s"'<>`]*)?/gi,
                (token, prefix, host: string, path = "") => {
                    const name = host.toLowerCase();
                    if (name !== instanceHost && !this.hosts.has(name)) {
                        return token;
                    }
                    const target = xLinkTarget(path);
                    return prefix ? target : target.slice("https://".length);
                },
            ) ?? null
        );
    }

    resolve(value: string | null, instanceUrl: string) {
        if (!value) {
            return value;
        }
        const url = URL.parse(value, instanceUrl);
        if (!url) {
            return value;
        }
        if (
            url.host !== new URL(instanceUrl).host &&
            !this.hosts.has(url.host)
        ) {
            return url.href;
        }
        return xLinkTarget(url.pathname + url.search + url.hash);
    }

    // Ordinary feeds can also link to a post, or quote the URL in their text.
    articleFields(
        article: Pick<
            Article,
            "title" | "url" | "author" | "summary" | "imageUrl"
        >,
    ) {
        return {
            title: this.publicLinks(article.title),
            url: this.publicLinks(article.url),
            author: this.publicLinks(article.author),
            summary: this.publicLinks(article.summary),
            imageUrl: this.publicLinks(article.imageUrl),
        };
    }
}
