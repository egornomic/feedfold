import type { Article } from "../../../../shared/types.js";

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
export function articleText(article: Article, showFull: boolean): ArticleText {
    const source = article.feedContentHtml ? "feed" : "excerpt";
    if (!article.url || article.media) {
        return { source, fullContent: "unavailable" };
    }
    const { extractionStatus } = article;
    if (extractionStatus === "complete" && article.contentHtml) {
        return showFull
            ? { source: "full", fullContent: "visible" }
            : { source, fullContent: "cached" };
    }
    if (
        showFull &&
        (extractionStatus === "pending" || extractionStatus === "processing")
    ) {
        return { source, fullContent: "loading" };
    }
    if (showFull && extractionStatus === "failed") {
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
