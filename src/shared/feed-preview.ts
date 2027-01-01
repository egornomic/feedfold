import type {
    Feed,
    FeedEntryDate,
    FeedPreview,
    FeedPreviewArticle,
    FeedPreviewEntries,
    WebFeedField,
} from "./types.js";
import { applyXPostOptions, type XPostOptions, xTimeline } from "./x.js";
import { youtubeFeedChannelId } from "./youtube.js";

export const WEB_SELECTION_CHANGED =
    "The page selection changed elsewhere. Reload the page to review the saved selection.";
export const FEED_PREVIEW_ARTICLE_LIMIT = 3;
export const INITIAL_ARTICLE_LIMIT = 10;

export function byNewestEntry(a: FeedEntryDate, b: FeedEntryDate): number {
    return (b.xRepostSortAt ?? b.publishedAt ?? "").localeCompare(
        a.xRepostSortAt ?? a.publishedAt ?? "",
    );
}

export type FeedChoices = Pick<Feed, "xPosts" | "includeShorts">;

export function publishedFeedChoices(
    feedUrl: string,
    choices: { xPosts?: Partial<XPostOptions>; includeShorts?: boolean },
    previous: FeedChoices = {},
): FeedChoices {
    if (xTimeline(feedUrl)) {
        return { xPosts: applyXPostOptions(previous.xPosts, choices.xPosts) };
    }
    if (youtubeFeedChannelId(feedUrl)) {
        return {
            includeShorts:
                choices.includeShorts ?? previous.includeShorts ?? false,
        };
    }
    return {};
}

export function selectedPreview(
    preview: FeedPreview,
    { xPosts, includeShorts }: FeedChoices,
): FeedPreviewEntries {
    const { xExtras, shorts } = preview;
    const sections: FeedPreviewEntries[] = [preview];
    if (shorts && includeShorts) {
        sections.push(shorts);
    }
    if (xExtras && xPosts?.includeReplies) {
        sections.push(xExtras.replies);
    }
    if (xExtras && xPosts?.includeRetweets) {
        sections.push(xExtras.retweets);
    }
    if (sections.length === 1) {
        return preview;
    }
    return {
        totalArticles: sections.reduce(
            (total, section) => total + section.totalArticles,
            0,
        ),
        articles: sections
            .flatMap((section) => section.articles)
            .sort(byNewestEntry)
            .slice(0, FEED_PREVIEW_ARTICLE_LIMIT),
    };
}

export function sampleEntries(articles: FeedPreviewArticle[]) {
    return articles
        .slice(0, FEED_PREVIEW_ARTICLE_LIMIT)
        .map(({ title, url, author, publishedAt, summary, imageUrl }) => ({
            title,
            url,
            author,
            publishedAt,
            summary,
            imageUrl,
        }));
}

export function webFeedPreview(articles: FeedPreviewArticle[]) {
    const fields: WebFeedField[] = [];
    if (articles.some((article) => article.title.length > 0)) {
        fields.push("title");
    }
    if (articles.some((article) => article.url)) {
        fields.push("link");
    }
    if (articles.some((article) => article.publishedAt)) {
        fields.push("date");
    }
    if (articles.some((article) => article.author)) {
        fields.push("author");
    }
    if (articles.some((article) => article.summary)) {
        fields.push("summary");
    }
    if (articles.some((article) => article.imageUrl)) {
        fields.push("image");
    }
    return {
        availableFields: fields,
        itemCount: articles.length,
        articles: sampleEntries(articles),
    };
}
