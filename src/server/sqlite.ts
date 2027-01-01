import type Sqlite from "better-sqlite3";

// Reserve the writer before reading any state the change depends on. SQLite
// cannot upgrade a read snapshot after another connection has written to it.
export function writeTransaction<T>(
    connection: Sqlite.Database,
    change: () => T,
): T {
    return connection.transaction(change).immediate();
}

export type Row = Record<string, unknown>;

export function now(): string {
    return new Date().toISOString();
}

export function toBoolean(value: unknown): boolean {
    return value === 1;
}
