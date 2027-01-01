import { JSDOM } from "jsdom";
import { extractHttpLinks } from "../../../../shared/article-links.js";
import { type XPostKind, xPostId } from "../../../../shared/x.js";
import { youtubeVideoId } from "../../../../shared/youtube.js";
import { feedSummary } from "../../../content/html.js";
import { XMirrors } from "../../../content/x-mirrors.js";
import type { ParsedFeed } from "../publication.js";
// Nitter shows minutes on the page and whole seconds in RSS. X IDs
// encode milliseconds, so even posts in the same second stay in order.
export function xPublishedAt(id: string, rssDate?: string) {
    const time = Number(BigInt(id) >> 22n) + 1288834974657;
    if (rssDate && Date.parse(rssDate) !== Math.floor(time / 1000) * 1000) {
        return rssDate;
    }
    return new Date(time).toISOString();
}

function mirroredVideo(href: string) {
    const url = URL.parse(href);
    if (
        !url ||
        !["http:", "https:"].includes(url.protocol) ||
        youtubeVideoId(url)
    ) {
        return null;
    }
    const shortLink = /^\/[\w-]{11}\/?$/.test(url.pathname);
    if (
        !shortLink &&
        url.pathname !== "/watch" &&
        !/^\/shorts\/[\w-]+\/?$/.test(url.pathname)
    ) {
        return null;
    }

    // A bare path can also name an ordinary page. Only match that exact link.
    const key = shortLink ? url.href : url.origin;
    const original = new URL(
        url.pathname + url.search + url.hash,
        shortLink ? "https://youtu.be" : "https://www.youtube.com",
    );
    const id = youtubeVideoId(original);
    return id?.length === 11 ? { id, key, original, mirror: url.host } : null;
}

// A timeline can link to a video mirror in the body while keeping the
// original URL in its title. Match IDs within a post before restoring links
// on that mirror, including links inside quoted posts.
export function youtubeMirrors(feed: ParsedFeed): Set<string> {
    const mirrors = new Set<string>();
    for (const { title, feedContentHtml } of feed.articles) {
        const ids = extractHttpLinks(title)
            .map(({ href }) => youtubeVideoId(new URL(href)))
            .filter((id) => id !== null);
        if (!ids.length || !feedContentHtml) {
            continue;
        }
        const body = JSDOM.fragment(feedContentHtml);
        for (const link of body.querySelectorAll("a[href]")) {
            const video = mirroredVideo(link.getAttribute("href") ?? "");
            if (video && ids.includes(video.id)) {
                mirrors.add(video.key);
            }
        }
    }
    return mirrors;
}

export function postContent(
    html: string,
    instanceUrl: string,
    xMirrors: XMirrors,
    mirrors?: ReadonlySet<string>,
) {
    const fragment = JSDOM.fragment(html);
    const host = new URL(instanceUrl).host;
    const body = fragment.ownerDocument.createElement("div");
    body.append(fragment);
    for (const element of body.querySelectorAll("[href], [src], [poster]")) {
        for (const attribute of ["href", "src", "poster"]) {
            const value = element.getAttribute(attribute);
            if (value) {
                element.setAttribute(
                    attribute,
                    xMirrors.resolve(value, instanceUrl) ?? value,
                );
            }
        }
        if (element.tagName !== "A") {
            continue;
        }
        const href = element.getAttribute("href") ?? "";
        const label = element.textContent?.trim() ?? "";
        const video = mirrors?.size ? mirroredVideo(href) : null;
        if (video && mirrors?.has(video.key)) {
            element.setAttribute("href", video.original.href);
            if (
                !element.childElementCount &&
                (label.startsWith(`${video.mirror}/`) || label === href)
            ) {
                element.textContent = label.replace(
                    video.mirror,
                    video.original.host,
                );
            }
        }
    }
    const feedContentHtml = xMirrors.publicLinks(body.innerHTML, host);
    return {
        feedContentHtml,
        summary: feedSummary(feedContentHtml),
        xQuotedId: quoteId(body),
    };
}

export function xContentHtml(
    html: string | null,
    instanceUrl: string,
    xMirrors = new XMirrors(),
) {
    return html
        ? postContent(html, instanceUrl, xMirrors).feedContentHtml
        : html;
}

export function bareQuote(html: string | null) {
    return html && /^\s*(?:<hr\s*\/?>\s*)?<blockquote\b/i.test(html);
}

// Nitter uses the original writer's link and publication time for reposts,
// including when that writer is not the account we follow.
export function xPostKind(
    feedUrl: string,
    postUrl: string | null,
    title: string,
    html: string | null = null,
): XPostKind {
    const account = new URL(feedUrl).pathname.split("/")[1]?.toLowerCase();
    const author =
        postUrl && new URL(postUrl).pathname.split("/")[1]?.toLowerCase();
    if (author !== account || /^(?:Pinned: )?RT (?:by )?@\w+:/.test(title)) {
        return "repost";
    }
    const replyTo = title.match(/^R to @(\w+):/)?.[1];
    if (replyTo) {
        return replyTo.toLowerCase() === account ? "self-reply" : "reply";
    }
    // A bare quote has no contribution from the account we follow.
    return bareQuote(html) ? "repost" : "post";
}

export function xQuotedId(html: string | null): string | null {
    return html?.includes("<blockquote") ? quoteId(JSDOM.fragment(html)) : null;
}

function quoteId(body: ParentNode) {
    // A quoted post can contain both ordinary status links and another quote.
    const quote = body.querySelector("blockquote");
    return xPostId(
        quote
            ?.querySelector(":scope > footer > cite > a[href]")
            ?.getAttribute("href"),
    );
}
