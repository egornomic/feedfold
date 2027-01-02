import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type Sqlite from "better-sqlite3";
import {
    BUSY,
    BUSY_RETRY_MS,
    scheduleWrite,
    tryWrite,
    writeBeforeRequest,
} from "./background/writes.js";
import { ApplicationApiError } from "./errors.js";
import type { ServicePolicy } from "./service-policy.js";
import { isStorageFull, writeTransaction } from "./sqlite.js";

type DailyResource =
    | "article_extraction"
    | "feed_discovery"
    | "media_proxy"
    | "outbound_request"
    | "web_analysis";
type ConcurrentResource =
    "article_extraction" | "chromium" | "outbound_request";

// Leases only expire to recover slots from crashed processes; running holders keep renewing theirs.
const LEASE_MS = 120_000;
const FIRST_WAIT_STEP_MS = 25;
const MAX_WAIT_STEP_MS = 500;
// Releasing a refresh frees its 36-byte ID. Keep the warning smaller
// so it fits even on a full database page.
const STORAGE_LIMIT_MESSAGE = "Library storage limit reached.";

export class QuotaExceededError extends ApplicationApiError {
    constructor(message: string) {
        super(429, message, "quota_exceeded");
        this.name = "QuotaExceededError";
    }
}

export function quotaMessage(error: unknown): string | null {
    if (error instanceof QuotaExceededError) {
        return error.message;
    }
    return isStorageFull(error) ? STORAGE_LIMIT_MESSAGE : null;
}

async function runWithLease<T>(release: () => void, task: () => Promise<T>) {
    try {
        return await task();
    } finally {
        release();
    }
}

export class QuotaService {
    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly policy: ServicePolicy,
        private readonly now: () => Date = () => new Date(),
    ) {
        const byteLimit = policy.quotas.globalStoredBytes;
        if (byteLimit !== null) {
            const pageSize = Number(
                sqlite.pragma("page_size", { simple: true }),
            );
            sqlite.pragma(
                `max_page_count = ${Math.max(1, Math.floor(byteLimit / pageSize))}`,
            );
        }
    }

    private dailyLimit(resource: DailyResource): number | null {
        const quotas = this.policy.quotas;
        switch (resource) {
            case "feed_discovery":
                return quotas.feedDiscoveriesPerDay;
            case "web_analysis":
                return quotas.webAnalysesPerDay;
            case "article_extraction":
                return quotas.articleExtractionsPerDay;
            case "media_proxy":
                return quotas.mediaProxyRequestsPerDay;
            case "outbound_request":
                return quotas.outboundRequestsPerDay;
        }
    }

    concurrentLimit(resource: ConcurrentResource): number | null {
        const quotas = this.policy.quotas;
        switch (resource) {
            case "chromium":
                return quotas.chromiumConcurrent;
            case "article_extraction":
                return quotas.articleExtractionsConcurrent;
            case "outbound_request":
                return quotas.outboundRequestsConcurrent;
        }
    }

    consume(
        resource: Exclude<DailyResource, "outbound_request">,
        userId: number,
    ): void {
        this.consumeDaily(resource, `user:${userId}`);
    }

    private consumeDaily(resource: DailyResource, scope: string): void {
        const limit = this.dailyLimit(resource);
        if (limit === null) {
            return;
        }
        const day = this.now().toISOString().slice(0, 10);
        writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare(
                    "DELETE FROM quota_daily_usage WHERE day < date(?, '-2 days')",
                )
                .run(day);
            const used = Number(
                this.sqlite
                    .prepare(
                        "SELECT count FROM quota_daily_usage WHERE scope " +
                            "= ? AND resource = ? AND day = ?",
                    )
                    .pluck()
                    .get(scope, resource, day) ?? 0,
            );
            if (used >= limit) {
                const labels: Record<DailyResource, string> = {
                    article_extraction: "full-article extraction",
                    feed_discovery: "feed discovery",
                    media_proxy: "media loading",
                    outbound_request: "outbound request",
                    web_analysis: "web-page analysis",
                };
                throw new QuotaExceededError(
                    resource === "outbound_request"
                        ? "The server has reached today's outbound request " +
                              "limit. Try again tomorrow."
                        : "This account has reached today's " +
                              `${labels[resource]} limit. Try again tomorrow.`,
                );
            }
            this.sqlite
                .prepare(
                    `INSERT INTO quota_daily_usage (scope, resource, day, count)
           VALUES (?, ?, ?, 1)
           ON CONFLICT(scope, resource, day) DO UPDATE SET count = count + 1`,
                )
                .run(scope, resource, day);
        });
    }

    private acquire(resource: ConcurrentResource): (() => void) | null {
        const limit = this.concurrentLimit(resource);
        if (limit === null) {
            if (resource === "outbound_request") {
                this.countOutboundRequest();
            }
            return () => {};
        }
        const id = randomUUID();
        const leaseUntil = () =>
            new Date(this.now().getTime() + LEASE_MS).toISOString();
        const acquired = writeTransaction(this.sqlite, () => {
            this.sqlite
                .prepare("DELETE FROM quota_leases WHERE expires_at <= ?")
                .run(this.now().toISOString());
            const active = Number(
                this.sqlite
                    .prepare(
                        "SELECT COUNT(*) FROM quota_leases WHERE resource = ?",
                    )
                    .pluck()
                    .get(resource),
            );
            if (active >= limit) {
                return false;
            }
            if (resource === "outbound_request") {
                this.countOutboundRequest();
            }
            this.sqlite
                .prepare(
                    "INSERT INTO quota_leases (id, resource, expires_at) VALUES (?, ?, ?)",
                )
                .run(id, resource, leaseUntil());
            return true;
        });
        if (!acquired) {
            return null;
        }
        const stopRenewal = scheduleWrite(this.sqlite, LEASE_MS / 2, () => {
            this.sqlite
                .prepare("UPDATE quota_leases SET expires_at = ? WHERE id = ?")
                .run(leaseUntil(), id);
        });
        // A completed response is still valid when another writer delays
        // the release of its slot. Closed libraries let the lease expire.
        const remove = () =>
            this.sqlite
                .prepare("DELETE FROM quota_leases WHERE id = ?")
                .run(id);
        const release = () => {
            if (this.sqlite.open && tryWrite(this.sqlite, remove) === BUSY) {
                setTimeout(release, BUSY_RETRY_MS).unref();
            }
        };
        return () => {
            stopRenewal();
            release();
        };
    }

    async runChromium<T>(task: () => Promise<T>): Promise<T> {
        const release = this.acquire("chromium");
        if (!release) {
            throw new QuotaExceededError(
                "The server is already analyzing other web pages. Try again shortly.",
            );
        }
        return runWithLease(release, task);
    }

    async runArticleExtraction<T>(task: () => Promise<T>): Promise<T> {
        // Unlike a new preview, this job is already in the reader's queue.
        // Another process using the last slot must not cause it to fail.
        return runWithLease(await this.waitForSlot("article_extraction"), task);
    }

    async runOutbound<T>(task: () => Promise<T>): Promise<T> {
        return runWithLease(await this.startOutboundRequest(), task);
    }

    private countOutboundRequest() {
        this.consumeDaily("outbound_request", "global");
    }

    countRedirect(signal: AbortSignal) {
        return writeBeforeRequest(this.sqlite, signal, () =>
            this.countOutboundRequest(),
        );
    }

    private async waitForSlot(
        resource: "article_extraction" | "outbound_request",
        signal?: AbortSignal,
    ): Promise<() => void> {
        const timeout = AbortSignal.timeout(120_000);
        const waiting = signal ? AbortSignal.any([signal, timeout]) : timeout;
        for (let attempt = 0; ; attempt += 1) {
            waiting.throwIfAborted();
            const release = tryWrite(this.sqlite, () => this.acquire(resource));
            if (release !== null && release !== BUSY) {
                return release;
            }
            // Vary retries so workers do not all recheck the same SQLite rows at once.
            const step = Math.min(
                MAX_WAIT_STEP_MS,
                FIRST_WAIT_STEP_MS * 2 ** attempt,
            );
            await delay(Math.random() * step, undefined, { signal: waiting });
        }
    }

    startOutboundRequest(signal?: AbortSignal) {
        return this.waitForSlot("outbound_request", signal);
    }

    assertAccountStorage(userId: number, additionalBytes = 0): void {
        const { articlesPerAccount, storedBytesPerAccount } =
            this.policy.quotas;
        if (articlesPerAccount === null && storedBytesPerAccount === null) {
            return;
        }
        const row = this.sqlite
            .prepare(
                `SELECT COUNT(*) AS articleCount, COALESCE(SUM(articles.stored_bytes), 0) AS storedBytes
                 FROM library_articles JOIN articles INDEXED BY article_stats_idx ON articles.id = library_articles.article_id
                 WHERE library_articles.user_id = ?`,
            )
            .get(userId) as { articleCount: number; storedBytes: number };
        if (
            articlesPerAccount !== null &&
            row.articleCount > articlesPerAccount
        ) {
            throw new QuotaExceededError(
                "This account has reached its " +
                    `${articlesPerAccount.toLocaleString("en-US")} article limit.`,
            );
        }
        if (
            storedBytesPerAccount !== null &&
            row.storedBytes + additionalBytes > storedBytesPerAccount
        ) {
            throw new QuotaExceededError(
                "This account has reached its stored-data limit.",
            );
        }
    }

    assertGlobalStorage(additionalBytes = 0): void {
        const limit = this.policy.quotas.globalStoredBytes;
        if (limit === null) {
            return;
        }
        const pageCount = Number(
            this.sqlite.pragma("page_count", { simple: true }),
        );
        const pageSize = Number(
            this.sqlite.pragma("page_size", { simple: true }),
        );
        // Pages freed by a migration or a removal are available to SQLite.
        const freePages = Number(
            this.sqlite.pragma("freelist_count", { simple: true }),
        );
        if ((pageCount - freePages) * pageSize + additionalBytes > limit) {
            throw new QuotaExceededError(STORAGE_LIMIT_MESSAGE);
        }
    }
}
