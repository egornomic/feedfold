const X_HOST = "x.com";
const X_HOSTS = new Set([
    X_HOST,
    "www.x.com",
    "twitter.com",
    "www.twitter.com",
]);
// Recognize public and former mirrors in pasted links and saved articles.
// Only the server's configured instances are used to fetch timelines.
export const NITTER_HOSTS = new Set([
    "nitter.net",
    "nitter.xitter.cc",
    "nitter.jaydenha.uk",
    "nitter.meowing.monster",
    "nitter.poast.org",
    "nitter.privacydev.net",
    "xcancel.com",
    "rss.xcancel.com",
    "shitter.privacy2026.st",
    "nitter.netbub.com",
    "nitter.catsarch.com",
    "nitter.mizuki.st",
    "nitter.r4fo.com",
    "nitter.tiekoetter.is",
    "xnologin.com",
    "xcopy.uk",
    "nitter.kareem.st",
    "nohup.cz",
    "nitter.click",
    "shi.meowing.de",
    "nitter.mie.foundation",
    "nitter.miningtcup.me",
    "nitter.femboy.delivery",
    "nitter.space",
    "lightbrd.com",
    "bitter.st",
    "twit.0r.cx",
    "xxcancel.com",
    "twiiit.com",
]);
const X_USERNAME = /^[a-zA-Z0-9_]{1,15}$/;
const X_TIMELINE_TABS = new Set(["media", "search"]);
const STATUS_ID = /^\d{1,30}$/;
const ANCHOR = /<a\b[^>]*\bhref=(['"])(.*?)\1[^>]*>[\s\S]*?<\/a>/gi;

export type XPostKind = "post" | "self-reply" | "reply" | "repost";

export interface XPostOptions {
    includeReplies: boolean;
    includeRetweets: boolean;
}

export const DEFAULT_X_POSTS: XPostOptions = {
    includeReplies: false,
    includeRetweets: false,
};

export function xFeedUrl(
    value: string,
    instanceUrls: readonly string[] = [],
): string | null {
    if (!URL.canParse(value)) {
        return null;
    }
    const url = new URL(value);
    if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
    ) {
        return null;
    }
    if (
        !X_HOSTS.has(url.host) &&
        !NITTER_HOSTS.has(url.host) &&
        !instanceUrls.some((base) => new URL(base).host === url.host)
    ) {
        return null;
    }

    const parts = url.pathname.split("/").filter(Boolean);
    if (!parts[0] || !X_USERNAME.test(parts[0])) {
        return null;
    }
    if (parts.length > 1 && parts.at(-1) === "rss") {
        parts.pop();
    }
    // Both profile tabs are inputs to one timeline. Each subscription
    // chooses which posts to keep, independently of the pasted link.
    if (parts[1] === "with_replies" && parts.length === 2) {
        parts.pop();
    }
    if (
        parts.length !== 1 &&
        !(parts.length === 2 && X_TIMELINE_TABS.has(parts[1] ?? ""))
    ) {
        return null;
    }
    url.protocol = "https:";
    url.host = X_HOST;
    url.port = "";
    url.pathname = `/${parts.join("/")}/rss`;
    if (parts.length === 1) {
        url.search = "";
    }
    url.hash = "";
    return url.toString();
}

// The /rss suffix identifies a subscription internally. X only serves
// the corresponding profile or tab at its public address.
export function xProfileUrl(value: string): string | null {
    return xFeedUrl(value)?.replace(/\/rss(?=\?|$)/, "") ?? null;
}

export function xPostId(value: string | null | undefined): string | null {
    if (!value) {
        return null;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    if (url.hostname.toLowerCase() !== X_HOST) {
        return null;
    }
    const parts = url.pathname.split("/").filter(Boolean);
    const statusIndex = parts.indexOf("status");
    const postId = statusIndex >= 0 ? parts[statusIndex + 1] : null;
    return postId && STATUS_ID.test(postId) ? postId : null;
}

function isVideoAnchor(anchor: string): boolean {
    if (!/<br\b[^>]*>\s*Video\s*<br\b[^>]*>/i.test(anchor)) {
        return false;
    }
    const text = anchor
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return /^Video$/i.test(text) && /<img\b/i.test(anchor);
}

export function xVideoPostIds(
    articleUrl: string | null | undefined,
    feedContentHtml: string | null | undefined,
): string[] {
    if (!feedContentHtml) {
        return [];
    }
    const postIds = new Set<string>();
    for (const match of feedContentHtml.matchAll(ANCHOR)) {
        const anchor = match[0];
        const postId = xPostId(match[2]);
        if (postId && isVideoAnchor(anchor)) {
            postIds.add(postId);
        }
    }
    if (
        postIds.size === 0 &&
        /(?:amplify|ext_tw)_video_thumb/i.test(feedContentHtml)
    ) {
        const postId = xPostId(articleUrl);
        if (postId) {
            postIds.add(postId);
        }
    }
    return [...postIds];
}

export function xVideoPlaceholderId(articleId: number, postId: string): string {
    return `article-${articleId}-x-video-${postId}`;
}

export function withXVideoPlaceholder(
    html: string,
    postId: string,
    articleId: number,
): string {
    const placeholder = `<div id="${xVideoPlaceholderId(articleId, postId)}"></div>`;
    return html.replace(ANCHOR, (anchor, _quote: string, href: string) =>
        xPostId(href) === postId && isVideoAnchor(anchor)
            ? placeholder
            : anchor,
    );
}
