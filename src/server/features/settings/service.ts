import type Sqlite from "better-sqlite3";
import {
    applyCustomPromptChanges,
    changedCustomPromptIds,
    PROMPT_CONFLICT,
} from "../../../shared/ai-prompts.js";
import type { ApiInput } from "../../../shared/api/operations.js";
import {
    type AppSettings,
    normalizeFeedPollInterval,
} from "../../../shared/types.js";
import { ApplicationApiError } from "../../errors.js";
import type { AiRepository } from "../ai/repository.js";
import type { SettingsRepository } from "./repository.js";

export class SettingsService {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly repository: SettingsRepository,
        private readonly ai: AiRepository,
    ) {}

    findSettings(userId: number): AppSettings | null {
        return this.repository.findSettings(userId);
    }

    getSettings(userId: number): AppSettings {
        const settings = this.findSettings(userId);
        if (!settings) {
            throw new Error("Account settings not found.");
        }
        return settings;
    }

    updateSettings(
        userId: number,
        input: ApiInput<"updateSettings">,
    ): AppSettings {
        return this.sqlite.transaction(() => {
            const current = this.getSettings(userId);
            const customPrompts = input.customPromptChanges
                ? applyCustomPromptChanges(
                      current.customPrompts,
                      input.customPromptChanges,
                  )
                : current.customPrompts;
            if (!customPrompts) {
                throw new ApplicationApiError(409, PROMPT_CONFLICT);
            }
            const next: AppSettings = {
                ordering: input.ordering ?? current.ordering,
                sortDirection: input.sortDirection ?? current.sortDirection,
                groupRelatedArticles:
                    input.groupRelatedArticles ?? current.groupRelatedArticles,
                pollIntervalMinutes:
                    input.pollIntervalMinutes === undefined
                        ? current.pollIntervalMinutes
                        : normalizeFeedPollInterval(input.pollIntervalMinutes),
                duplicateArticleWindowDays:
                    input.duplicateArticleWindowDays ??
                    current.duplicateArticleWindowDays,
                singleKeyShortcuts:
                    input.singleKeyShortcuts ?? current.singleKeyShortcuts,
                markReadOnScroll:
                    input.markReadOnScroll ?? current.markReadOnScroll,
                showYouTubeDescriptions:
                    input.showYouTubeDescriptions ??
                    current.showYouTubeDescriptions,
                translationLanguage:
                    input.translationLanguage?.trim() ||
                    current.translationLanguage,
                summaryPrompt:
                    input.summaryPrompt?.trim() || current.summaryPrompt,
                translationPrompt:
                    input.translationPrompt?.trim() ||
                    current.translationPrompt,
                customPrompts,
            };

            this.repository.saveSettings(userId, next);
            if (next.summaryPrompt !== current.summaryPrompt) {
                this.ai.deleteDefaultArticleSummaries(userId);
            }
            this.ai.deleteCustomPromptArticleSummaries(
                userId,
                changedCustomPromptIds(
                    current.customPrompts,
                    next.customPrompts,
                ),
            );
            if (next.translationPrompt !== current.translationPrompt) {
                this.ai.deleteArticleTranslations(userId);
            }
            return this.getSettings(userId);
        })();
    }
}
