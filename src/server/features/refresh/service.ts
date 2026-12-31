import type { ApiInput } from "../../../shared/api/operations.js";
import type { RefreshResult } from "../../../shared/types.js";
import { FeedRequestDeferred } from "../feeds/polling-policy.js";
import type { FeedService } from "../feeds/service.js";
import {
    FeedSourceError,
    type FeedSourceLoader,
} from "../feeds/source-loader.js";
import type { FeedRecord } from "../feeds/types.js";

interface RefreshJob {
    refreshId: string;
    feed: FeedRecord;
    scheduled: boolean;
    phase: "queued" | "running";
}

type QueueLifecycle =
    | { phase: "created" }
    | { phase: "polling"; timer: NodeJS.Timeout }
    | { phase: "stopped" };

type ReaderListener = (
    sourceReaderId?: string,
    change?: ApiInput<"updateArticleState">,
) => void;

export class FeedRefreshService {
    // Keep insertion order so the oldest queued job runs first.
    private readonly jobs = new Set<RefreshJob>();
    private readonly listeners = new Map<number, Set<ReaderListener>>();
    private readonly versions = new Map<number, string>();

    private lifecycle: QueueLifecycle = { phase: "created" };
    private idleResolvers: Array<() => void> = [];

    constructor(
        private readonly feeds: FeedService,
        private readonly sourceLoader: FeedSourceLoader,
        private readonly concurrency = 3,
        private readonly maxPending = feeds.refreshQueueLimit() ??
            Number.POSITIVE_INFINITY,
    ) {}

    readerVersion(userId: number): string {
        let version = this.versions.get(userId);
        if (!version) {
            version = crypto.randomUUID();
            this.versions.set(userId, version);
        }
        return version;
    }

    start(): void {
        if (this.lifecycle.phase !== "created") {
            return;
        }
        this.requestScheduled(this.feeds.getDueFeedIds());
        const timer = setInterval(() => {
            this.requestScheduled(this.feeds.getDueFeedIds());
        }, 30_000);
        timer.unref();
        this.lifecycle = { phase: "polling", timer };
    }

    request(feedIds: number[]): RefreshResult {
        return this.enqueue(feedIds, false);
    }

    requestScheduled(feedIds: number[]): RefreshResult {
        return this.enqueue(feedIds, true);
    }

    private enqueue(feedIds: number[], scheduled: boolean): RefreshResult {
        if (this.lifecycle.phase === "stopped") {
            return { requested: 0, refreshingFeedIds: [] };
        }
        const available = this.maxPending - this.jobsIn("queued").length;
        if (available <= 0) {
            return { requested: 0, refreshingFeedIds: [] };
        }
        const candidates = this.feeds.getRefreshCandidates(feedIds);
        const accepted = new Set<number>();
        let requested = 0;
        for (const { feedIds: subscriptions, ...feed } of candidates) {
            if (requested >= available) {
                break;
            }
            const refreshId = this.feeds.claimRefresh(feed.id);
            if (refreshId) {
                this.jobs.add({ refreshId, feed, scheduled, phase: "queued" });
                requested++;
                for (const id of subscriptions) {
                    accepted.add(id);
                }
            }
        }
        this.pump();
        return {
            requested,
            refreshingFeedIds: feedIds.filter((id) => accepted.has(id)),
        };
    }

    subscribe(userId: number, listener: ReaderListener): () => void {
        const listeners =
            this.listeners.get(userId) ?? new Set<ReaderListener>();
        listeners.add(listener);
        this.listeners.set(userId, listeners);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) {
                this.listeners.delete(userId);
            }
        };
    }

    private jobsIn(phase: RefreshJob["phase"]): RefreshJob[] {
        return [...this.jobs].filter((job) => job.phase === phase);
    }

    private pump(): void {
        let running = this.jobsIn("running").length;
        for (const job of this.jobs) {
            if (running >= this.concurrency) {
                break;
            }
            if (job.phase !== "queued") {
                continue;
            }
            job.phase = "running";
            running += 1;
            void this.refresh(job).finally(() => {
                this.jobs.delete(job);
                this.pump();
            });
        }
        this.resolveIdleIfNeeded();
    }

    private async refresh({
        feed,
        scheduled,
        refreshId,
    }: RefreshJob): Promise<void> {
        if (!this.feeds.isCurrentRefresh(feed.id, refreshId)) {
            return;
        }
        let httpStatus: number | null = null;
        let changed: ReadonlySet<number> | null = null;
        try {
            this.feeds.polling.assertAllowed(feed.id);
            const result = await this.sourceLoader.load(
                feed,
                this.feeds.polling.forSource(feed.id),
            );
            httpStatus = result.httpStatus;
            changed = this.feeds.completeSourceRefresh(feed.id, {
                ...result,
                httpStatus: result.httpStatus ?? 200,
                scheduled,
                refreshId,
            });
        } catch (error) {
            if (error instanceof FeedRequestDeferred) {
                if (this.feeds.isCurrentRefresh(feed.id, refreshId)) {
                    this.feeds.polling.defer(feed.id, refreshId, error.until);
                }
                return;
            }
            const failure =
                error instanceof FeedSourceError
                    ? error.failure
                    : {
                          httpStatus,
                          errorKind:
                              httpStatus === null
                                  ? ("network" as const)
                                  : ("parse" as const),
                      };
            this.feeds.failSourceRefresh(feed.id, {
                ...failure,
                error: (error instanceof Error
                    ? error.message
                    : String(error)
                ).slice(0, 500),
                refreshId,
            });
        } finally {
            for (const userId of this.feeds.readersForRefresh(
                feed.id,
                changed,
            )) {
                this.notifyDataChanged(userId);
            }
        }
    }

    async waitForIdle(): Promise<void> {
        if (this.jobs.size === 0) {
            return;
        }
        await new Promise<void>((resolve) => this.idleResolvers.push(resolve));
    }

    async stop(): Promise<void> {
        if (this.lifecycle.phase === "polling") {
            clearInterval(this.lifecycle.timer);
        }
        this.lifecycle = { phase: "stopped" };
        for (const job of this.jobsIn("queued")) {
            this.jobs.delete(job);
            this.feeds.failSourceRefresh(job.feed.id, {
                refreshId: job.refreshId,
                httpStatus: null,
                error: "The refresh stopped because the server shut down. Refresh the feed again.",
                errorKind: "network",
            });
        }
        await this.waitForIdle();
    }

    private resolveIdleIfNeeded(): void {
        if (this.jobs.size > 0) {
            return;
        }
        const resolvers = this.idleResolvers;
        this.idleResolvers = [];
        for (const resolve of resolvers) {
            resolve();
        }
    }

    notifyDataChanged(
        userId: number,
        sourceReaderId?: string,
        change?: ApiInput<"updateArticleState">,
    ): void {
        this.versions.delete(userId);
        for (const listener of this.listeners.get(userId) ?? []) {
            try {
                listener(sourceReaderId, change);
            } catch {
                // A disconnected client must not leave the refresh queue permanently active.
            }
        }
    }
}
