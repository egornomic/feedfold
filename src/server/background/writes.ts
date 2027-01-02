import { setTimeout as delay } from "node:timers/promises";
import { type Database, SqliteError } from "better-sqlite3";
import { isStorageFull } from "../sqlite.js";

export const BUSY_RETRY_MS = 250;
export const FULL = Symbol("full");
export const BUSY = Symbol("busy");

type WriteMode = "background" | "shutdown";

// Only retry background writes. An interactive edit must report the lock
// to the reader instead of applying an old edit later.
export function tryWrite<T>(
    database: Database,
    write: () => T,
    mode: WriteMode = "background",
): T | typeof BUSY {
    // SQLite's busy handler blocks the entire server. Run one synchronous
    // attempt and restore the connection before yielding to the next request.
    const timeout = database.pragma("busy_timeout", { simple: true });
    // At shutdown there is no timer to retry the final write.
    if (mode === "background") {
        database.pragma("busy_timeout = 0");
    }
    try {
        return write();
    } catch (error) {
        if (error instanceof SqliteError && error.code === "SQLITE_BUSY") {
            return BUSY;
        }
        throw error;
    } finally {
        database.pragma(`busy_timeout = ${timeout}`);
    }
}

// A failed download must still release its claim. When SQLite cannot
// even store the error, wait for space before trying that local write again.
// Ordinary writes propagate SQLITE_FULL so the caller can report it.
export function tryMaintenanceWrite<T>(
    database: Database,
    write: () => T,
    mode?: WriteMode,
) {
    try {
        return tryWrite(database, write, mode);
    } catch (error) {
        if (isStorageFull(error)) {
            return FULL;
        }
        throw error;
    }
}

// A publisher request has its own deadline. Stop waiting if the page closes
// or the download is cancelled while another process has the writer.
export async function writeBeforeRequest(
    database: Database,
    signal: AbortSignal,
    write: () => void,
) {
    signal.throwIfAborted();
    while (tryWrite(database, write) === BUSY) {
        await delay(BUSY_RETRY_MS, undefined, { signal });
    }
}

// Renew a blocked lease as soon as possible. Waiting for the next regular
// interval would let another process claim the work while it is still active.
export function scheduleWrite(
    database: Database,
    intervalMs: number,
    write: () => void,
    firstRun: "now" | "later" = "later",
) {
    function run() {
        return tryMaintenanceWrite(database, write) === BUSY
            ? BUSY_RETRY_MS
            : intervalMs;
    }
    function tick() {
        timer = setTimeout(tick, run()).unref();
    }
    let timer = setTimeout(
        tick,
        firstRun === "now" ? run() : intervalMs,
    ).unref();
    return () => clearTimeout(timer);
}
