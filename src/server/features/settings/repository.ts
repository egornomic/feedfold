import type Sqlite from "better-sqlite3";
import type { AiCustomPrompt } from "../../../shared/ai.js";
import type { ApiInput } from "../../../shared/api/operations.js";
import {
    applySettings,
    changedSummaryPromptIds,
    PROMPT_CONFLICT,
} from "../../../shared/settings.js";
import type { AppSettings } from "../../../shared/types.js";
import { ApplicationApiError } from "../../errors.js";
import { type Row, toBoolean, writeTransaction } from "../../sqlite.js";

export class SettingsRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    findSettings(userId: number): AppSettings | null {
        const row = this.sqlite
            .prepare(
                `SELECT ordering, sort_direction AS sortDirection, group_related_articles AS groupRelatedArticles,
                poll_interval_minutes AS pollIntervalMinutes,
                duplicate_article_window_days AS duplicateArticleWindowDays,
                single_key_shortcuts AS singleKeyShortcuts,
                mark_read_on_scroll AS markReadOnScroll,
                show_youtube_descriptions AS showYouTubeDescriptions,
                translation_language AS translationLanguage,
                summary_prompt AS summaryPrompt,
                translation_prompt AS translationPrompt,
                custom_prompts_json AS customPromptsJson
         FROM settings WHERE user_id = ?`,
            )
            .get(userId) as Row | undefined;
        if (!row) {
            return null;
        }
        return {
            ordering: row.ordering as AppSettings["ordering"],
            sortDirection: row.sortDirection as AppSettings["sortDirection"],
            groupRelatedArticles: toBoolean(row.groupRelatedArticles),
            pollIntervalMinutes:
                row.pollIntervalMinutes as AppSettings["pollIntervalMinutes"],
            duplicateArticleWindowDays: Number(
                row.duplicateArticleWindowDays,
            ) as AppSettings["duplicateArticleWindowDays"],
            singleKeyShortcuts: toBoolean(row.singleKeyShortcuts),
            markReadOnScroll: toBoolean(row.markReadOnScroll),
            showYouTubeDescriptions: toBoolean(row.showYouTubeDescriptions),
            translationLanguage: String(row.translationLanguage),
            summaryPrompt: String(row.summaryPrompt),
            translationPrompt: String(row.translationPrompt),
            customPrompts: JSON.parse(
                String(row.customPromptsJson),
            ) as AiCustomPrompt[],
        };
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
        return writeTransaction(this.sqlite, () => {
            const current = this.getSettings(userId);
            const next = applySettings(current, input);
            if (!next) {
                throw new ApplicationApiError(409, PROMPT_CONFLICT);
            }
            this.saveSettings(userId, next);
            this.discardOutdatedResults(userId, current, next);
            return next;
        });
    }

    private discardOutdatedResults(
        userId: number,
        previous: AppSettings,
        next: AppSettings,
    ) {
        const ids = changedSummaryPromptIds(previous, next);
        if (ids.size) {
            const remove = this.sqlite.prepare(
                "DELETE FROM article_ai_summaries WHERE prompt_id IS ? AND user_id = ?",
            );
            for (const id of ids) {
                remove.run(id, userId);
            }
        }
        if (previous.translationPrompt !== next.translationPrompt) {
            this.sqlite
                .prepare(
                    "DELETE FROM article_ai_translations WHERE user_id = ?",
                )
                .run(userId);
        }
    }

    private saveSettings(userId: number, settings: AppSettings): void {
        this.sqlite
            .prepare(
                `UPDATE settings
         SET ordering = ?, sort_direction = ?, group_related_articles = ?,
             poll_interval_minutes = ?, duplicate_article_window_days = ?,
             single_key_shortcuts = ?, mark_read_on_scroll = ?, show_youtube_descriptions = ?,
             translation_language = ?, summary_prompt = ?, translation_prompt = ?,
             custom_prompts_json = ?
         WHERE user_id = ?`,
            )
            .run(
                settings.ordering,
                settings.sortDirection,
                settings.groupRelatedArticles ? 1 : 0,
                settings.pollIntervalMinutes,
                settings.duplicateArticleWindowDays,
                settings.singleKeyShortcuts ? 1 : 0,
                settings.markReadOnScroll ? 1 : 0,
                settings.showYouTubeDescriptions ? 1 : 0,
                settings.translationLanguage,
                settings.summaryPrompt,
                settings.translationPrompt,
                JSON.stringify(settings.customPrompts),
                userId,
            );
    }
}
