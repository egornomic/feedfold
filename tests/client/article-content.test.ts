import { describe, expect, it } from "vitest";
import {
  articleText,
  shouldShowArticleDescription,
} from "../../src/client/features/reader/article/article-content.js";
import type { Article } from "../../src/shared/types.js";
import { readerArticle } from "../helpers/reader-backlog.js";

describe("article content source selection", () => {
  const article = readerArticle({
    summary: "Feed summary",
    feedContentHtml: "<p>Commentary from the feed.</p>",
  });
  const downloaded: Article = {
    ...article,
    contentHtml: "<p>Publisher text.</p>",
    contentSource: "article",
    extractionStatus: "complete",
  };

  it("switches the translation source and the available action with the text on screen", () => {
    expect(articleText(downloaded, undefined)).toEqual({ source: "feed", fullContent: "cached" });
    expect(articleText(downloaded, "requested")).toEqual({
      source: "full",
      fullContent: "visible",
    });
  });

  it("waits for a download in progress and offers a retry after failure", () => {
    const loading = { ...article, extractionStatus: "processing" } as const;
    expect(articleText(loading, "requested")).toEqual({ source: "feed", fullContent: "loading" });

    const failed = { ...article, extractionStatus: "failed" } as const;
    expect(articleText(failed, "requested")).toEqual({ source: "feed", fullContent: "failed" });
  });

  it("translates the excerpt when the feed provides only a summary", () => {
    const excerpt = readerArticle({ summary: "Feed summary" });
    expect(articleText(excerpt, undefined).source).toBe("excerpt");
  });

  it("hides only YouTube descriptions when the preference is off", () => {
    const youtubeArticle: Article = {
      ...article,
      media: {
        provider: "youtube",
        type: "video",
        embedUrl: "https://www.youtube.com/embed/video-id",
        thumbnailUrl: "https://i.ytimg.com/vi/video-id/hqdefault.jpg",
        viewCount: null,
      },
    };

    expect(shouldShowArticleDescription(article, false)).toBe(true);
    expect(shouldShowArticleDescription(youtubeArticle, false)).toBe(false);
    expect(shouldShowArticleDescription(youtubeArticle, true)).toBe(true);
  });
});
