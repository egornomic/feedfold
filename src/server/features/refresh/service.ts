import type { RefreshResult } from "../../../shared/types.js";
import type { AppDatabase } from "../../database.js";
import { FeedRequestDeferred } from "../feeds/polling-policy.js";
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

export class FeedRefreshService {
    // Keep insertion order so the oldest queued job runs first.
    private readonly jobs = new Set<RefreshJob>();
    private lifecycle: QueueLifecycle = { phase: "created" };
    private idleResolvers: Array<() => void> = [];

    constructor(
        private readonly library: Pick<
            AppDatabase,
            "sources" | "ingestion" | "servicePolicy" | "readers"
        >,
        private readonly sourceLoader: FeedSourceLoader,
        private readonly concurrency = 3,
        private readonly maxPending = library.servicePolicy
            .maxPendingRefreshes ?? Number.POSITIVE_INFINITY,
    ) {}

    start(): void {
        if (this.lifecycle.phase !== "created") {
            return;
        }
        this.requestScheduled(this.library.sources.getDueFeedIds());
        const timer = setInterval(() => {
            this.requestScheduled(this.library.sources.getDueFeedIds());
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
        const candidates = this.library.sources.getRefreshCandidates(feedIds);
        const accepted = new Set<number>();
        let requested = 0;
        for (const { feedIds: subscriptions, ...feed } of candidates) {
            if (requested >= available) {
                break;
            }
            const refreshId = this.library.sources.claimRefresh(feed.id);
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
        const { sources, ingestion, readers } = this.library;
        if (!sources.isCurrentRefresh(feed.id, refreshId)) {
            return;
        }
        let httpStatus: number | null = null;
        let changed: ReadonlySet<number> | null = null;
        try {
            sources.polling.assertAllowed(feed.id);
            const result = await this.sourceLoader.load(
                feed,
                sources.polling.forSource(feed.id),
            );
            httpStatus = result.httpStatus;
            changed = ingestion.completeRefresh(feed.id, {
                ...result,
                httpStatus: result.httpStatus ?? 200,
                scheduled,
                refreshId,
            });
        } catch (error) {
            if (error instanceof FeedRequestDeferred) {
                if (sources.isCurrentRefresh(feed.id, refreshId)) {
                    sources.polling.defer(feed.id, refreshId, error.until);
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
            sources.markFeedFailure(feed.id, {
                ...failure,
                error: (error instanceof Error
                    ? error.message
                    : String(error)
                ).slice(0, 500),
                refreshId,
            });
        } finally {
            for (const userId of sources.readersForRefresh(feed.id, changed)) {
                readers.publish(userId);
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
            this.library.sources.markFeedFailure(job.feed.id, {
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
}
