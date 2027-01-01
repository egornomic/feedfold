import assert from "node:assert/strict";
import type Sqlite from "better-sqlite3";
import { articleSearchText } from "../shared/article-search.js";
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
            migration.after?.(database);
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
