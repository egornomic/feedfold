import type { AppDatabase } from "../../src/server/database.js";
import type { AiCustomPrompt } from "../../src/shared/types.js";

export function replacePrompts(database: AppDatabase, userId: number, prompts: AiCustomPrompt[]) {
  const current = database.settings.getSettings(userId).customPrompts;
  return [...current.map((remove) => ({ remove })), ...prompts.map((add) => ({ add }))];
}
