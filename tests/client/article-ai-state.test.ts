import { describe, expect, it } from "vitest";
import {
  closeSummary,
  dropFeedTextSummary,
  EMPTY_ARTICLE_SUMMARY_STATE,
  EMPTY_ARTICLE_TRANSLATION_STATE,
  settleSummary,
  settleTranslation,
  showOriginal,
  startSummary,
} from "../../src/client/features/reader/article/article-ai-state.js";
import type { ArticleAiSummary, ArticleAiTranslation } from "../../src/shared/types.js";

const summary: ArticleAiSummary = {
  text: "Today's news",
  promptId: null,
  provider: "openai",
  model: "test-model",
  sourceKind: "feed",
  generatedAt: "2026-11-04T00:00:00.000Z",
  usage: { inputTokens: null, outputTokens: null },
  grounding: null,
};

describe("article summary panel", () => {
  const loading = startSummary(EMPTY_ARTICLE_SUMMARY_STATE, null, true);
  const ready = settleSummary(loading, null, { summary });

  it("keeps the previous result readable during a retry and after an error", () => {
    const updating = startSummary(ready, null, true);
    expect(updating).toMatchObject({ kind: "loading", summary });
    const failed = settleSummary(updating, null, { error: "Rate limited" });
    expect(failed).toMatchObject({ kind: "failed", summary, error: "Rate limited" });
    expect(closeSummary(failed)).toMatchObject({ kind: "closed", failed: true });
  });

  it("asks for setup without offering to retry when no provider is configured", () => {
    const setup = startSummary(EMPTY_ARTICLE_SUMMARY_STATE, null, false);
    expect(setup.kind).toBe("setup-needed");
    expect(closeSummary(setup)).toMatchObject({ kind: "closed", failed: false });
  });

  it("hides the old summary and ignores its late error after switching actions", () => {
    const switched = startSummary(ready, "bullets", true);
    expect(settleSummary(switched, null, { error: "Too slow" })).toEqual({
      kind: "loading",
      promptId: "bullets",
      summary: null,
    });
  });

  it("leaves the panel closed when a pending summary arrives", () => {
    const closed = closeSummary(loading);
    expect(settleSummary(closed, null, { summary })).toMatchObject({
      kind: "closed",
      summary: null,
    });
  });

  it("discards only feed summaries when full text arrives, without interrupting an update", () => {
    expect(dropFeedTextSummary(ready)).toMatchObject({ kind: "outdated", summary: null });
    expect(dropFeedTextSummary(startSummary(ready, null, true))).toMatchObject({
      kind: "loading",
      summary: null,
    });
    const full = { ...summary, sourceKind: "full" } as const;
    expect(dropFeedTextSummary(settleSummary(loading, null, { summary: full }))).toMatchObject({
      kind: "ready",
      summary: full,
    });
  });
});

describe("article translation panel", () => {
  const translation: ArticleAiTranslation = {
    html: "<p>Nachrichten</p>",
    language: "German",
    provider: "openai",
    model: "test-model",
    sourceKind: "feed",
    generatedAt: "2026-11-04T00:00:00.000Z",
    usage: { inputTokens: null, outputTokens: null },
  };
  const translating = { kind: "translating", translation: null } as const;

  it("shows a finished translation only when it still matches the article and language", () => {
    expect(settleTranslation(translating, { translation, current: true })).toEqual({
      kind: "translated",
      translation,
    });
    expect(settleTranslation(translating, { translation, current: false })).toEqual({
      kind: "original",
      translation,
    });
  });

  it("ignores a translation that arrives after the reader went back to the original", () => {
    const original = showOriginal(translating);
    expect(settleTranslation(original, { translation, current: true })).toEqual(
      EMPTY_ARTICLE_TRANSLATION_STATE,
    );
  });

  it("asks for setup when the AI provider is missing and keeps the earlier translation", () => {
    const withEarlier = { kind: "translating", translation } as const;
    expect(settleTranslation(withEarlier, { error: "No key", configurationMissing: true })).toEqual(
      { kind: "setup-needed", translation },
    );
    expect(
      settleTranslation(withEarlier, { error: "Rate limited", configurationMissing: false }),
    ).toEqual({ kind: "failed", translation, error: "Rate limited" });
  });

  it("keeps a translation error on screen when the article text changes", () => {
    const failed = settleTranslation(translating, {
      error: "Rate limited",
      configurationMissing: false,
    });
    expect(showOriginal(failed)).toMatchObject({ kind: "failed", error: "Rate limited" });
  });
});
