import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import type Sqlite from "better-sqlite3";
import type {
    ArticlePageRequest,
    ArticleQuery,
} from "../../../shared/api/inputs.js";
import {
    cursorSnapshot,
    type PageOrder,
} from "../../../shared/reading/pages.js";
import { groupsByFeed } from "../../../shared/reading/query.js";
import type { ArticlePage } from "../../../shared/types.js";
import type { ArticleRepository } from "./repository.js";

export interface GroupedRequest {
    port: MessagePort;
    userId: number;
    query: ArticleQuery;
}

export interface GroupedResult {
    page?: ArticlePage;
    order: PageOrder;
    complete: boolean;
}

// Small libraries finish before a worker can start. Stop the index scan
// at the threshold, regardless of how much history this account has.
const LARGE_BACKLOG = 8_000;
const MAX_WORKERS = 2;

interface ReaderWorker {
    worker: Worker;
    userId: number;
    active: number;
}

export class ArticleLists {
    private readonly workers = new Set<ReaderWorker>();
    private readonly pending = new Map<string, PromiseWithResolvers<void>>();

    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly articles: ArticleRepository,
    ) {}

    private startWorker(userId: number) {
        const source = import.meta.url.endsWith(".ts");
        const file = source ? "./grouped-worker.ts" : "./grouped-worker.js";
        const worker = new Worker(new URL(file, import.meta.url), {
            workerData: this.sqlite.name,
            // Collect temporary title words between feeds instead of letting
            // the young generation grow to fit a whole library.
            resourceLimits: { maxYoungGenerationSizeMb: 16 },
            ...(source && { execArgv: ["--import", "tsx"] }),
        });
        const reader = { worker, userId, active: 0 };
        this.workers.add(reader);
        worker.once("error", (error) => console.error(error));
        worker.once("exit", () => this.workers.delete(reader));
        worker.unref();
        return reader;
    }

    private reader(userId: number) {
        // Keep repeat opens on the same connection. Start a second worker
        // only if another account is already preparing a large list.
        const readers = [...this.workers].sort((a, b) => a.active - b.active);
        const previous = readers.find((reader) => reader.userId === userId);
        if (previous) {
            return previous;
        }
        const available = readers[0];
        if (
            available &&
            (!available.active || readers.length === MAX_WORKERS)
        ) {
            available.userId = userId;
            return available;
        }
        return this.startWorker(userId);
    }

    private advance(key: string, complete: boolean) {
        this.pending.get(key)?.resolve();
        if (complete) {
            this.pending.delete(key);
        } else {
            this.pending.set(key, Promise.withResolvers<void>());
        }
    }

    private grouped(userId: number, query: ArticleQuery) {
        const reader = this.reader(userId);
        reader.active++;
        const { port1, port2 } = new MessageChannel();
        const first = Promise.withResolvers<ArticlePage>();
        const { snapshots } = this.articles;
        // An empty list has no snapshot, but still has a successful first page.
        let key: string | null | undefined;
        port1.on("message", ({ page, order, complete }: GroupedResult) => {
            if (page) {
                key = page.snapshotId ?? null;
                if (key) {
                    snapshots.store(userId, query, order, key);
                }
                first.resolve(page);
            } else if (key) {
                snapshots.extend(key, order);
            }
            if (key) {
                this.advance(key, complete);
            }
        });
        port1.once("close", () => {
            reader.active--;
            // A stopped worker must never turn a partial list into a complete one.
            if (key && this.pending.has(key)) {
                snapshots.discard(key);
                this.advance(key, true);
            }
            if (key === undefined) {
                first.reject(
                    new Error("Grouped reading stopped before the first page."),
                );
            }
        });
        const job: GroupedRequest = { port: port2, userId, query };
        reader.worker.postMessage(job, [port2]);
        return first.promise;
    }

    async listArticlePage(
        userId: number,
        request: ArticlePageRequest,
    ): Promise<ArticlePage> {
        if ("cursor" in request) {
            const key = cursorSnapshot(request);
            for (;;) {
                const page = this.articles.listArticlePage(userId, request);
                const next = this.pending.get(key);
                // A page with a known successor is final. At the current end
                // a rule may have hidden rows, so wait for more candidates.
                if (page.nextCursor || !next) {
                    return page;
                }
                await next.promise;
            }
        }
        const grouped = groupsByFeed(request);
        if (
            grouped &&
            request.state === "unread" &&
            !request.search &&
            !this.sqlite.memory &&
            this.sqlite
                .prepare(
                    "SELECT 1 FROM library_articles WHERE user_id = ? AND is_read = 0 LIMIT 1 OFFSET ?",
                )
                .get(userId, LARGE_BACKLOG - 1)
        ) {
            const { previousSnapshot, ...query } = request;
            return this.grouped(userId, query);
        }
        // A refresh compares the two complete queues to find removed articles.
        while (
            !grouped &&
            request.previousSnapshot &&
            this.pending.has(request.previousSnapshot)
        ) {
            await this.pending.get(request.previousSnapshot)?.promise;
        }
        return this.articles.listArticlePage(userId, request);
    }

    close() {
        return Promise.all(
            [...this.workers].map(({ worker }) => worker.terminate()),
        );
    }
}
