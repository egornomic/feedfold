import assert from "node:assert/strict";
import Sqlite from "better-sqlite3";
import { articleSearchText } from "../shared/article-search.js";
import {
    DEFAULT_FEED_POLL_INTERVAL_MINUTES,
    type FeedPollIntervalMinutes,
} from "../shared/feed-options.js";
import { DEFAULT_ARTICLE_ORDERING } from "../shared/reading-options.js";
import { XMirrors } from "./content/x-mirrors.js";
import { accounts } from "./migrations/001-accounts.js";
import { reader } from "./migrations/006-reader.js";
import { sharedSources } from "./migrations/037-shared-sources.js";
import { pollingAndSearch } from "./migrations/053-polling-and-search.js";
import { library } from "./migrations/069-library.js";
import type { Migration } from "./migrations/migration.js";
import { writeTransaction } from "./sqlite.js";

const migrations = [
    ...accounts,
    ...reader,
    ...sharedSources,
    ...pollingAndSearch,
    ...library,
];

function rebuildTables<T>(database: Sqlite.Database, change: () => T): T {
    database.pragma("foreign_keys = OFF");
    try {
        return writeTransaction(database, change);
    } finally {
        database.pragma("foreign_keys = ON");
    }
}

export function migrateDatabase(
    database: Sqlite.Database,
    throughVersion = Infinity,
    xMirrors = XMirrors.configured(),
    pollIntervalMinutes: FeedPollIntervalMinutes = DEFAULT_FEED_POLL_INTERVAL_MINUTES,
): void {
    database.function(
        "article_text",
        { deterministic: true },
        articleSearchText,
    );
    database.exec(
        "CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY " +
            "KEY, applied_at TEXT NOT NULL)",
    );

    function apply(migration: Migration) {
        const { version } = migration;
        if (migration.sql) {
            database.exec(migration.sql);
        }
        migration.after?.(database, xMirrors);
        const violations = database.pragma("foreign_key_check") as unknown[];
        assert(
            violations.length === 0,
            `Migration ${version} broke foreign keys`,
        );
        database
            .prepare(
                "INSERT INTO migrations (version, applied_at) VALUES (?, ?)",
            )
            .run(version, new Date().toISOString());
    }

    const versions = database.prepare("SELECT version FROM migrations").pluck();
    if (throughVersion === Infinity && versions.get() === undefined) {
        // Save the first library and its defaults together. If another process
        // started first, resume its upgrades without resetting any preferences.
        const created = rebuildTables(database, () => {
            if (versions.get() !== undefined) {
                return false;
            }
            for (const migration of migrations) {
                apply(migration);
            }
            database
                .prepare(
                    "UPDATE settings SET ordering = ?, poll_interval_minutes = ? WHERE user_id = 1",
                )
                .run(DEFAULT_ARTICLE_ORDERING, pollIntervalMinutes);
            return true;
        });
        if (created) {
            return;
        }
    }

    const applied = new Set(versions.all());
    const recorded = database.prepare(
        "SELECT 1 FROM migrations WHERE version = ?",
    );
    for (const migration of migrations) {
        const { version } = migration;
        if (version > throughVersion) {
            break;
        }
        if (applied.has(version)) {
            continue;
        }
        const write = migration.foreignKeysOff
            ? rebuildTables
            : writeTransaction;
        write(database, () => {
            // Another process may have upgraded this file while we waited.
            if (!recorded.get(version)) {
                apply(migration);
            }
        });
    }
}

export function initializeDatabase(
    connection: Sqlite.Database,
    pollIntervalMinutes: FeedPollIntervalMinutes = DEFAULT_FEED_POLL_INTERVAL_MINUTES,
    xMirrors = XMirrors.configured(),
) {
    connection.pragma("busy_timeout = 5000");
    connection.pragma("foreign_keys = ON");
    try {
        connection.pragma("journal_mode = WAL");
    } catch (error) {
        if (
            !(error instanceof Sqlite.SqliteError) ||
            error.code !== "SQLITE_BUSY"
        ) {
            throw error;
        }
        // Concurrent openers can both hold read locks on a new file.
        // Wait for the writer with the configured timeout before retrying.
        connection.exec("BEGIN IMMEDIATE; COMMIT");
        connection.pragma("journal_mode = WAL");
    }
    migrateDatabase(connection, Infinity, xMirrors, pollIntervalMinutes);
}
