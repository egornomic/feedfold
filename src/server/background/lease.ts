import type Sqlite from "better-sqlite3";
import { writeTransaction } from "../sqlite.js";
import { scheduleWrite, tryWrite } from "./writes.js";

const WORKER_LEASE_MS = 120_000;

export class WorkerLease {
    readonly id: number;
    private stopRenewal?: () => void;

    constructor(private readonly connection: Sqlite.Database) {
        this.id = this.register(null).id;
    }

    start(onRequeued: () => void): void {
        this.stopRenewal = scheduleWrite(
            this.connection,
            WORKER_LEASE_MS / 2,
            () => {
                if (this.renew()) {
                    onRequeued();
                }
            },
        );
    }

    // Opening another connection must not cancel an active download. Only
    // recover jobs whose worker closed or stopped renewing its lease.
    renew(): boolean {
        return this.register(this.id).requeued;
    }

    private register(id: number | null) {
        return writeTransaction(this.connection, () => {
            const now = Date.now();
            // A null ID asks SQLite for a new worker on the first call.
            const worker = this.connection
                .prepare(
                    "INSERT OR REPLACE INTO background_workers(id, expires_at) VALUES (?, ?)",
                )
                .run(id, now + WORKER_LEASE_MS);
            this.connection
                .prepare("DELETE FROM background_workers WHERE expires_at <= ?")
                .run(now);
            this.connection.exec(`
                UPDATE feed_sources SET refresh_id = NULL, refresh_worker = NULL WHERE refresh_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM background_workers WHERE id = refresh_worker)
            `);
            const pending = this.connection
                .prepare(
                    `UPDATE articles SET extraction_status = 'pending', extraction_worker = NULL
                     WHERE extraction_status = 'processing'
                       AND NOT EXISTS (SELECT 1 FROM background_workers WHERE id = extraction_worker)`,
                )
                .run();
            return {
                id: Number(worker.lastInsertRowid),
                requeued: pending.changes > 0,
            };
        });
    }

    close(): void {
        this.stopRenewal?.();
        // A locked database will reclaim the lease at its normal expiry.
        tryWrite(this.connection, () =>
            this.connection
                .prepare("DELETE FROM background_workers WHERE id = ?")
                .run(this.id),
        );
    }
}
