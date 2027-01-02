import Sqlite from "better-sqlite3";

export function isStorageFull(error: unknown): boolean {
    return error instanceof Sqlite.SqliteError && error.code === "SQLITE_FULL";
}

// Reserve the writer before reading any state the change depends on. SQLite
// cannot upgrade a read snapshot after another connection has written to it.
export function writeTransaction<T>(
    connection: Sqlite.Database,
    change: () => T,
): T {
    return connection.transaction(change).immediate();
}

export function now(): string {
    return new Date().toISOString();
}

export function toBoolean(value: number): boolean {
    return value === 1;
}

export function configureConnection(connection: Sqlite.Database) {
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
}
