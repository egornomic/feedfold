import type { AppDatabase } from "../../src/server/database.js";
import type { AiCustomPrompt } from "../../src/shared/types.js";

export function replacePrompts(database: AppDatabase, userId: number, prompts: AiCustomPrompt[]) {
  const current = database.settings.getSettings(userId).customPrompts;
  return [...current.map((remove) => ({ remove })), ...prompts.map((add) => ({ add }))];
}

export function saveSummary(database: AppDatabase, userId: number, id: number) {
  const article = database.articles.getArticle(userId, id);
  if (!article) throw new Error("Missing article");
  database.ai.saveArticleAiSummary(userId, id, article.contentRevision, {
    promptVersion: 1,
    promptId: null,
    sourceKind: "feed",
    provider: "openai",
    model: "test-model",
    text: "Saved summary",
    usage: { inputTokens: 1, outputTokens: 1 },
  });
}
