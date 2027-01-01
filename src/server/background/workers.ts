import { setTimeout as delay } from "node:timers/promises";
import type { Database } from "better-sqlite3";
import { BUSY, BUSY_RETRY_MS, tryWrite } from "./writes.js";

// The queue owns ordering and cancellation. The pool runs only jobs it
// has taken and waits for those jobs to finish during shutdown.
export class WorkerPool<Job> {
    #active = 0;
    #stopped = false;
    #retry: NodeJS.Timeout | undefined;
    #idle: PromiseWithResolvers<void> | null = null;

    constructor(
        private readonly database: Database,
        private readonly capacity: number,
        private readonly take: () => Job | undefined,
        private readonly run: (job: Job) => Promise<void>,
    ) {}

    get stopped() {
        return this.#stopped;
    }

    start() {
        if (this.#retry) {
            return;
        }
        while (!this.#stopped && this.#active < this.capacity) {
            const job = tryWrite(this.database, this.take);
            if (job === BUSY) {
                this.#retry = setTimeout(() => {
                    this.#retry = undefined;
                    this.start();
                }, BUSY_RETRY_MS);
                return;
            }
            if (job === undefined) {
                break;
            }
            this.#active++;
            void this.run(job).finally(() => {
                this.#active--;
                this.start();
            });
        }
        this.resolveIdle();
    }

    private resolveIdle() {
        if (this.#active === 0 && !this.#retry) {
            this.#idle?.resolve();
            this.#idle = null;
        }
    }

    // Keep the response in this worker and retry only its local transaction.
    // If shutdown cannot commit it, the next worker recovers the claim.
    async save(write: () => void) {
        while (tryWrite(this.database, write) === BUSY && !this.#stopped) {
            await delay(BUSY_RETRY_MS);
        }
    }

    waitForIdle(): Promise<void> {
        if (!this.#active && !this.#retry) {
            return Promise.resolve();
        }
        this.#idle ??= Promise.withResolvers<void>();
        return this.#idle.promise;
    }

    stop() {
        this.#stopped = true;
        clearTimeout(this.#retry);
        this.#retry = undefined;
        this.resolveIdle();
        return this.waitForIdle();
    }
}
