import type { Article } from "../../../../shared/types.js";

export type FullTextRequest = "sending" | "requested";

export type ArticleText =
    | { source: "full"; fullContent: "visible" }
    | {
          source: "feed" | "excerpt";
          fullContent:
              | "unavailable"
              | "available"
              | "loading"
              | "failed"
              | "cached";
      };

// A download in progress or a failed one leaves the feed text readable and translatable.
export function articleText(
    article: Article,
    request: FullTextRequest | undefined,
): ArticleText {
    const source = article.feedContentHtml ? "feed" : "excerpt";
    if (!article.url || article.media) {
        return { source, fullContent: "unavailable" };
    }
    const { extractionStatus } = article;
    if (extractionStatus === "complete" && article.contentHtml) {
        return request
            ? { source: "full", fullContent: "visible" }
            : { source, fullContent: "cached" };
    }
    if (
        request === "sending" ||
        (request &&
            (extractionStatus === "pending" ||
                extractionStatus === "processing"))
    ) {
        return { source, fullContent: "loading" };
    }
    if (request && extractionStatus === "failed") {
        return { source, fullContent: "failed" };
    }
    return { source, fullContent: "available" };
}

export function shouldShowArticleDescription(
    article: Article,
    showYouTubeDescriptions: boolean,
): boolean {
    return article.media?.provider !== "youtube" || showYouTubeDescriptions;
}
