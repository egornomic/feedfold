import { type FeedPreviewArticle, sampleEntries } from "../feed-preview.js";
import type { WebFeedSelectionInput } from "./inputs.js";

export type WebFeedConfig = WebFeedSelectionInput["config"];
export type WebFeedSelectors = WebFeedConfig["selectors"];
export type WebFeedField = Exclude<keyof WebFeedSelectors, "item">;

export interface WebFeedCandidate {
    id: string;
    label: string;
    itemCount: number;
    availableFields: WebFeedField[];
    config: WebFeedConfig;
    articles: FeedPreviewArticle[];
}

interface WebFeedGroups {
    pageUrl: string;
    title: string;
    candidates: WebFeedCandidate[];
    suggestedCandidateIds: string[];
    selectedCandidateId: string | null;
    savedSelectionMatched: boolean;
}

export interface WebFeedPage extends WebFeedGroups {
    snapshotId: string;
    messageToken: string;
}

export type WebFeedAnalysis =
    WebFeedPage | (WebFeedGroups & { snapshotId: null });

export const WEB_SELECTION_CHANGED =
    "The page selection changed elsewhere. Reload the page to review the saved selection.";

const ARTICLE_FIELDS = {
    title: "title",
    link: "url",
    date: "publishedAt",
    author: "author",
    summary: "summary",
    image: "imageUrl",
} satisfies Record<WebFeedField, keyof FeedPreviewArticle>;

export const WEB_FEED_FIELDS = Object.keys(
    ARTICLE_FIELDS,
) as readonly WebFeedField[];

export function webFeedPreview(articles: FeedPreviewArticle[]) {
    return {
        availableFields: WEB_FEED_FIELDS.filter((field) =>
            articles.some((article) => article[ARTICLE_FIELDS[field]]),
        ),
        itemCount: articles.length,
        articles: sampleEntries(articles),
    };
}

export const WEB_FEED_MESSAGES = {
    select: "feedfold:web-feed-select",
    highlight: "feedfold:web-feed-highlight",
} as const;

export function parseWebFeedSelectionMessage(
    value: unknown,
    messageToken: string,
    candidateIds: ReadonlySet<string>,
) {
    if (!value || typeof value !== "object") {
        return null;
    }

    const message = value as Record<string, unknown>;
    if (
        message.type !== WEB_FEED_MESSAGES.select ||
        message.messageToken !== messageToken
    ) {
        return null;
    }

    const { candidateId } = message;
    if (
        candidateId === null ||
        (typeof candidateId === "string" && candidateIds.has(candidateId))
    ) {
        return { candidateId };
    }
    return null;
}

export function webFeedHighlightMessage(
    messageToken: string,
    candidateId: string | null,
) {
    return {
        type: WEB_FEED_MESSAGES.highlight,
        messageToken,
        candidateId,
    };
}
