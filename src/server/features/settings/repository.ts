import type Sqlite from "better-sqlite3";
import type { AiCustomPrompt } from "../../../shared/ai.js";
import {
    DEFAULT_ARTICLE_SUMMARY_PROMPT,
    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
    DEFAULT_CUSTOM_PROMPTS,
} from "../../../shared/ai-prompts.js";
import type { ApiInput } from "../../../shared/api/operations.js";
import type { FeedPollIntervalMinutes } from "../../../shared/feed-options.js";
import { DEFAULT_ARTICLE_ORDERING } from "../../../shared/reading-options.js";
import {
    applySettings,
    changedSummaryPromptIds,
    PROMPT_CONFLICT,
} from "../../../shared/settings.js";
import type { AppSettings } from "../../../shared/types.js";
import { ApplicationApiError } from "../../errors.js";
import { toBoolean, writeTransaction } from "../../sqlite.js";

type SettingsRow = Omit<
    AppSettings,
    | "groupRelatedArticles"
    | "singleKeyShortcuts"
    | "markReadOnScroll"
    | "showYouTubeDescriptions"
    | "customPrompts"
> & {
    groupRelatedArticles: number;
    singleKeyShortcuts: number;
    markReadOnScroll: number;
    showYouTubeDescriptions: number;
    customPrompts: string;
};

// Only a new library already has a settings row at this point. It comes
// from the first migration and has the defaults from that release.
export function createReaderSettings(
    sqlite: Sqlite.Database,
    userId: number,
    pollIntervalMinutes: FeedPollIntervalMinutes,
) {
    sqlite
        .prepare(
            `INSERT OR REPLACE INTO settings (
                user_id, ordering, poll_interval_minutes, single_key_shortcuts, mark_read_on_scroll,
                show_youtube_descriptions, translation_language, summary_prompt,
                translation_prompt, custom_prompts_json
             ) VALUES (?, ?, ?, 1, 1, 0, 'English', ?, ?, ?)`,
        )
        .run(
            userId,
            DEFAULT_ARTICLE_ORDERING,
            pollIntervalMinutes,
            DEFAULT_ARTICLE_SUMMARY_PROMPT,
            DEFAULT_ARTICLE_TRANSLATION_PROMPT,
            JSON.stringify(DEFAULT_CUSTOM_PROMPTS),
        );
}

export function claimReaderSettings(sqlite: Sqlite.Database, userId: number) {
    // An unclaimed server can predate the current signup default.
    sqlite
        .prepare("UPDATE settings SET ordering = ? WHERE user_id = ?")
        .run(DEFAULT_ARTICLE_ORDERING, userId);
}

export class SettingsRepository {
    constructor(private readonly sqlite: Sqlite.Database) {}

    findSettings(userId: number): AppSettings | null {
        const row = this.sqlite
            .prepare<[number], SettingsRow>(
                `SELECT ordering, sort_direction AS sortDirection, group_related_articles AS groupRelatedArticles,
                poll_interval_minutes AS pollIntervalMinutes,
                duplicate_article_window_days AS duplicateArticleWindowDays,
                single_key_shortcuts AS singleKeyShortcuts,
                mark_read_on_scroll AS markReadOnScroll,
                show_youtube_descriptions AS showYouTubeDescriptions,
                translation_language AS translationLanguage,
                summary_prompt AS summaryPrompt,
                translation_prompt AS translationPrompt,
                custom_prompts_json AS customPrompts
         FROM settings WHERE user_id = ?`,
            )
            .get(userId);
        if (!row) {
            return null;
        }
        return {
            ...row,
            groupRelatedArticles: toBoolean(row.groupRelatedArticles),
            singleKeyShortcuts: toBoolean(row.singleKeyShortcuts),
            markReadOnScroll: toBoolean(row.markReadOnScroll),
            showYouTubeDescriptions: toBoolean(row.showYouTubeDescriptions),
            customPrompts: JSON.parse(row.customPrompts) as AiCustomPrompt[],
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
        const row: SettingsRow = {
            ...settings,
            groupRelatedArticles: Number(settings.groupRelatedArticles),
            singleKeyShortcuts: Number(settings.singleKeyShortcuts),
            markReadOnScroll: Number(settings.markReadOnScroll),
            showYouTubeDescriptions: Number(settings.showYouTubeDescriptions),
            customPrompts: JSON.stringify(settings.customPrompts),
        };
        this.sqlite
            .prepare(
                `UPDATE settings SET
                    ordering = @ordering, sort_direction = @sortDirection,
                    group_related_articles = @groupRelatedArticles, poll_interval_minutes = @pollIntervalMinutes,
                    duplicate_article_window_days = @duplicateArticleWindowDays,
                    single_key_shortcuts = @singleKeyShortcuts, mark_read_on_scroll = @markReadOnScroll,
                    show_youtube_descriptions = @showYouTubeDescriptions,
                    translation_language = @translationLanguage, summary_prompt = @summaryPrompt,
                    translation_prompt = @translationPrompt, custom_prompts_json = @customPrompts
                 WHERE user_id = @userId`,
            )
            .run({ userId, ...row });
    }
}
