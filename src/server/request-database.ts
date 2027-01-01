import { realpathSync } from "node:fs";
import Sqlite from "better-sqlite3";
import { enableWal, writeTransaction } from "./sqlite.js";

export const requestLimitSchema = `
    CREATE TABLE auth_rate_limits (
        key_hash TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
    );
    CREATE INDEX auth_rate_limits_reset_at_idx ON auth_rate_limits(reset_at);`;

// Servers share the IP budget and visits waiting for a library writer.
// Account cooldowns stay with the library, including in backups.
function openRequests(library: Sqlite.Database) {
    const requests = new Sqlite(
        library.memory
            ? ":memory:"
            : `${realpathSync(library.name)}.requests.db`,
    );
    try {
        enableWal(requests);
        writeTransaction(requests, () => {
            if (requests.pragma("user_version", { simple: true })) {
                return;
            }
            requests.exec(requestLimitSchema);
            requests.exec(`CREATE TABLE pending_activity (
                visit_key TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                last_seen_at TEXT,
                visited_at TEXT NOT NULL
            )`);
            // Carry active windows across the cutover. The keys are opaque,
            // so copy all unexpired counters once and let unused ones expire.
            const active = library.prepare(
                "SELECT key_hash, attempts, reset_at FROM auth_rate_limits WHERE reset_at > ?",
            );
            const insert = requests.prepare(
                "INSERT INTO auth_rate_limits VALUES (@key_hash, @attempts, @reset_at)",
            );
            for (const row of active.iterate(Date.now())) {
                insert.run(row);
            }
            requests.pragma("user_version = 1");
        });
        return requests;
    } catch (error) {
        requests.close();
        throw error;
    }
}

export class RequestDatabase {
    private requests?: Sqlite.Database;

    constructor(readonly library: Sqlite.Database) {}

    get connection() {
        this.requests ??= openRequests(this.library);
        return this.requests;
    }

    close() {
        this.requests?.close();
    }
}
