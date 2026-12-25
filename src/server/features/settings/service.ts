import type Sqlite from "better-sqlite3";
import { changedCustomPromptIds } from "../../../shared/ai-prompts.js";
import {
    type AppSettings,
    normalizeFeedPollInterval,
} from "../../../shared/types.js";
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

    updateSettings(userId: number, input: Partial<AppSettings>): AppSettings {
        const current = this.getSettings(userId);
        const next: AppSettings = {
            ordering: input.ordering ?? current.ordering,
            sortDirection: input.sortDirection ?? current.sortDirection,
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
            summaryPrompt: input.summaryPrompt?.trim() || current.summaryPrompt,
            translationPrompt:
                input.translationPrompt?.trim() || current.translationPrompt,
            customPrompts: input.customPrompts ?? current.customPrompts,
        };

        this.sqlite.transaction(() => {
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
        })();
        return this.getSettings(userId);
    }
}
