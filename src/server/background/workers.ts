// The queue owns ordering and cancellation. The pool runs only jobs it
// has taken and waits for those jobs to finish during shutdown.
export class WorkerPool<Job> {
    #active = 0;
    #stopped = false;
    #idle: PromiseWithResolvers<void> | null = null;

    constructor(
        private readonly capacity: number,
        private readonly take: () => Job | undefined,
        private readonly run: (job: Job) => Promise<void>,
    ) {}

    get stopped() {
        return this.#stopped;
    }

    start() {
        while (!this.#stopped && this.#active < this.capacity) {
            const job = this.take();
            if (job === undefined) {
                break;
            }
            this.#active++;
            void this.run(job).finally(() => {
                this.#active--;
                this.start();
            });
        }
        if (this.#active === 0) {
            this.#idle?.resolve();
            this.#idle = null;
        }
    }

    waitForIdle(): Promise<void> {
        if (!this.#active) {
            return Promise.resolve();
        }
        this.#idle ??= Promise.withResolvers<void>();
        return this.#idle.promise;
    }

    stop() {
        this.#stopped = true;
        return this.waitForIdle();
    }
}
