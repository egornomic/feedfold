import { queryOptions } from "@tanstack/react-query";
import type { FeedPreview, FeedPreviewArticle } from "../../src/shared/types";
import { xFeedUrl } from "../../src/shared/x";

export const suggestions = [
    {
        title: "Hacker News",
        topic: "Technology and independent projects",
        icon: "https://news.ycombinator.com/y18.svg",
        url: "https://hnrss.org/frontpage",
    },
    {
        title: "Ars Technica",
        topic: "Science, technology and policy",
        icon: "https://cdn.arstechnica.net/wp-content/uploads/2016/10/cropped-ars-logo-512_480-60x60.png",
        url: "https://feeds.arstechnica.com/arstechnica/index",
    },
    {
        title: "NASA",
        topic: "Space exploration and discoveries",
        icon: "https://www.nasa.gov/wp-content/plugins/nasa-hds-core-setup/assets/favicons/favicon-96x96.png",
        url: "https://www.nasa.gov/feed/",
    },
];

export type Suggestion = (typeof suggestions)[number];
export type Subscription = { title: string; url: string; folder?: string };

export function preview(url: string) {
    return queryOptions({
        queryKey: ["preview", url],
        queryFn: async (): Promise<FeedPreview> => {
            const response = await fetch(
                `/preview?url=${encodeURIComponent(url)}`,
            );
            const result = await response.json();
            if (result.error) {
                throw new Error(result.error);
            }
            return result;
        },
        staleTime: Infinity,
        retry: false,
    });
}

export function headline(story: FeedPreviewArticle) {
    return story.title || story.summary || "Untitled post";
}

export function storyLink(story: FeedPreviewArticle) {
    return story.url && /^https?:\/\//i.test(story.url) ? story.url : undefined;
}

export function importFeeds(xml: string, existing: Subscription[]) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const rows = doc.querySelectorAll("opml > body outline[xmlUrl]");
    if (!rows.length) {
        throw new Error(
            "No subscriptions found. Choose an OPML file from your reader.",
        );
    }
    const seen = new Set(existing.map((feed) => feed.url));
    const feeds: Subscription[] = [];
    let duplicates = 0;
    const failed: string[] = [];
    for (const [index, row] of rows.entries()) {
        const address = row.getAttribute("xmlUrl")?.trim() ?? "";
        const title = row.getAttribute("title") || row.getAttribute("text");
        const parsed = URL.parse(address);
        if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
            failed.push(
                `Feed ${index + 1} — ${title || address || "Missing feed address"}`,
            );
            continue;
        }
        const url = xFeedUrl(address) ?? parsed.href;
        if (seen.has(url)) {
            duplicates++;
            continue;
        }
        const folders = [];
        for (
            let parent = row.parentElement;
            parent?.localName === "outline";
            parent = parent.parentElement
        ) {
            folders.unshift(
                parent.getAttribute("text") || parent.getAttribute("title"),
            );
        }
        feeds.push({
            title: title || parsed.hostname,
            url,
            folder: folders.join(" / "),
        });
        seen.add(url);
    }
    return { feeds, duplicates, failed };
}
