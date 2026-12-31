import { describe, expect, it } from "vitest";
import {
  articleContentView,
  articleTranslationSourceKind,
  fullContentToggleAction,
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
    expect(articleContentView(downloaded, false)).toBe("feed");
    expect(articleTranslationSourceKind(downloaded, false)).toBe("feed");
    expect(fullContentToggleAction(downloaded, false)).toBe("show");

    expect(articleContentView(downloaded, true)).toBe("full");
    expect(articleTranslationSourceKind(downloaded, true)).toBe("full");
    expect(fullContentToggleAction(downloaded, true)).toBe("hide");
  });

  it("waits for a download in progress and offers a retry after failure", () => {
    const loading = { ...article, extractionStatus: "processing" } as const;
    expect(articleContentView(loading, true)).toBe("loading");
    expect(fullContentToggleAction(loading, true)).toBe("wait");
    expect(articleTranslationSourceKind(loading, true)).toBe("feed");

    const failed = { ...article, extractionStatus: "failed" } as const;
    expect(articleContentView(failed, true)).toBe("failed");
    expect(fullContentToggleAction(failed, true)).toBe("load");
  });

  it("translates the excerpt when the feed provides only a summary", () => {
    const excerpt = readerArticle({ summary: "Feed summary" });
    expect(articleContentView(excerpt, false)).toBe("summary");
    expect(articleTranslationSourceKind(excerpt, false)).toBe("excerpt");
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
