import type { Article } from "../../shared/types.js";
import { nitterConfig } from "../network/nitter.js";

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
