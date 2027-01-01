import assert from "node:assert/strict";
import Sqlite from "better-sqlite3";
import { articleSearchText } from "../shared/article-search.js";
import {
    DEFAULT_FEED_POLL_INTERVAL_MINUTES,
    normalizeFeedPollInterval,
} from "../shared/feed-options.js";
import { DEFAULT_ARTICLE_ORDERING } from "../shared/reading-options.js";
import { XMirrors } from "./content/x-mirrors.js";
import { accounts } from "./migrations/001-accounts.js";
import { reader } from "./migrations/006-reader.js";
import { sharedSources } from "./migrations/037-shared-sources.js";
import { pollingAndSearch } from "./migrations/053-polling-and-search.js";
import { library } from "./migrations/069-library.js";
import { writeTransaction } from "./sqlite.js";

const migrations = [
    ...accounts,
    ...reader,
    ...sharedSources,
    ...pollingAndSearch,
    ...library,
];

export function migrateDatabase(
    database: Sqlite.Database,
    throughVersion = Infinity,
    xMirrors = XMirrors.configured(),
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
    const appliedVersions = new Set(
        database.prepare("SELECT version FROM migrations").pluck().all(),
    );
    for (const migration of migrations) {
        const { version } = migration;
        if (version > throughVersion) {
            break;
        }
        if (appliedVersions.has(version)) {
            continue;
        }
        const apply = () => {
            // A second process may have upgraded this file while we waited for the writer.
            if (
                database
                    .prepare("SELECT 1 FROM migrations WHERE version = ?")
                    .get(version)
            ) {
                return;
            }
            if (migration.sql) {
                database.exec(migration.sql);
            }
            migration.after?.(database, xMirrors);
            const violations = database.pragma(
                "foreign_key_check",
            ) as unknown[];
            assert(
                violations.length === 0,
                `Migration ${version} broke foreign keys`,
            );
            database
                .prepare(
                    "INSERT INTO migrations (version, applied_at) VALUES (?, ?)",
                )
                .run(version, new Date().toISOString());
        };
        if (migration.foreignKeysOff) {
            database.pragma("foreign_keys = OFF");
        }
        try {
            writeTransaction(database, apply);
        } finally {
            if (migration.foreignKeysOff) {
                database.pragma("foreign_keys = ON");
            }
        }
    }
}

export function initializeDatabase(
    connection: Sqlite.Database,
    defaultPollIntervalMinutes = DEFAULT_FEED_POLL_INTERVAL_MINUTES,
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
    const wasNewDatabase =
        connection
            .prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
            )
            .get() === undefined;
    migrateDatabase(connection, Infinity, xMirrors);
    if (wasNewDatabase) {
        connection
            .prepare(
                "UPDATE settings SET ordering = ?, poll_interval_minutes = ? WHERE user_id = 1",
            )
            .run(
                DEFAULT_ARTICLE_ORDERING,
                normalizeFeedPollInterval(defaultPollIntervalMinutes),
            );
    }
}
