import type Sqlite from "better-sqlite3";

export interface Migration {
    version: number;
    sql?: string;
    after?: (database: Sqlite.Database) => void;
    foreignKeysOff?: boolean;
}
