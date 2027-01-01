import { randomBytes } from "node:crypto";
import type Sqlite from "better-sqlite3";
import {
    DEFAULT_ARTICLE_SUMMARY_PROMPT,
    DEFAULT_ARTICLE_TRANSLATION_PROMPT,
    DEFAULT_CUSTOM_PROMPTS,
} from "../../../shared/ai-prompts.js";
import type { FeedPollIntervalMinutes } from "../../../shared/reading-options.js";
import { DEFAULT_ARTICLE_ORDERING } from "../../../shared/reading-options.js";

const LEGACY_OWNER = "__legacy_owner__";

export interface AccountUser {
    id: number;
    publicId: string;
    username: string;
    hasPassword: boolean;
}

export interface StoredUser extends AccountUser {
    passwordHash: string;
    passwordEnrolledAt: string | null;
    webauthnUserId: Buffer;
}

export function accountCounts(sqlite: Sqlite.Database) {
    // A disabled account still takes a server slot. The unclaimed library
    // becomes the first reader's account at signup.
    return sqlite
        .prepare(`SELECT COUNT(*) FILTER (WHERE enabled = 1) AS active,
                                 COUNT(*) FILTER (WHERE username <> ?) AS registered
                          FROM users`)
        .get(LEGACY_OWNER) as { active: number; registered: number };
}

export function createUser(
    sqlite: Sqlite.Database,
    {
        username,
        webauthnUserId = randomBytes(32),
        passwordHash,
        hasPassword,
        at,
        pollIntervalMinutes,
    }: {
        username: string;
        webauthnUserId?: Buffer;
        passwordHash: string;
        hasPassword: boolean;
        at: string;
        pollIntervalMinutes: FeedPollIntervalMinutes;
    },
): AccountUser {
    const publicId = randomBytes(16).toString("hex");
    const identity = {
        username,
        publicId,
        webauthnUserId,
        passwordHash,
        hasPassword: Number(hasPassword),
        passwordEnrolledAt: hasPassword ? at : null,
        at,
    };
    const legacy = sqlite
        .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
        .get(LEGACY_OWNER) as { id: number } | undefined;
    let id: number;
    if (legacy) {
        sqlite
            .prepare(
                `UPDATE users
                 SET username = @username, password_hash = @passwordHash, has_password = @hasPassword,
                     password_enrolled_at = @passwordEnrolledAt, public_id = @publicId, webauthn_user_id = @webauthnUserId,
                     enabled = 1, updated_at = @at, last_active_at = @at
                 WHERE id = @id`,
            )
            .run({ ...identity, id: legacy.id });
        id = legacy.id;
        // An unclaimed server can predate the current signup default.
        sqlite
            .prepare("UPDATE settings SET ordering = ? WHERE user_id = ?")
            .run(DEFAULT_ARTICLE_ORDERING, id);
    } else {
        const result = sqlite
            .prepare(
                `INSERT INTO users (
                    username, password_hash, has_password, password_enrolled_at, public_id,
                    webauthn_user_id, enabled, created_at, updated_at, last_active_at
                 ) VALUES (@username, @passwordHash, @hasPassword, @passwordEnrolledAt, @publicId,
                           @webauthnUserId, 1, @at, @at, @at)`,
            )
            .run(identity);
        id = Number(result.lastInsertRowid);
        sqlite
            .prepare(
                `INSERT INTO settings (
                    user_id, ordering, poll_interval_minutes, single_key_shortcuts, mark_read_on_scroll,
                    show_youtube_descriptions, translation_language, summary_prompt,
                    translation_prompt, custom_prompts_json
                 ) VALUES (?, ?, ?, 1, 1, 0, 'English', ?, ?, ?)`,
            )
            .run(
                id,
                DEFAULT_ARTICLE_ORDERING,
                pollIntervalMinutes,
                DEFAULT_ARTICLE_SUMMARY_PROMPT,
                DEFAULT_ARTICLE_TRANSLATION_PROMPT,
                JSON.stringify(DEFAULT_CUSTOM_PROMPTS),
            );
    }
    return { id, publicId, username, hasPassword };
}
