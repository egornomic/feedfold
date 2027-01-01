import type Sqlite from "better-sqlite3";
import type { XMirrors } from "../content/x-mirrors.js";

export interface Migration {
    version: number;
    sql?: string;
    after?: (database: Sqlite.Database, xMirrors: XMirrors) => void;
    foreignKeysOff?: boolean;
}
