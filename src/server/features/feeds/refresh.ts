import type { Database } from "better-sqlite3";
import type { RefreshResult } from "../../../shared/types.js";
import { WorkerPool } from "../../background/workers.js";
import { scheduleWrite, tryMaintenanceWrite } from "../../background/writes.js";
import type { XMirrors } from "../../content/x-mirrors.js";
import { quotaMessage } from "../../quota.js";
import type { ReaderChanges } from "../../reader-changes.js";
import type { ServicePolicy } from "../../service-policy.js";
import { feedReadError } from "./error.js";
import type { FeedIngestionService } from "./ingestion-service.js";
import { FeedRequestDeferred } from "./polling-policy.js";
import { type FeedClients, loadFeedSource } from "./source-loader.js";
import type {
    FeedSourceRepository,
    RefreshSource,
} from "./source-repository.js";

interface RefreshJob {
    refreshId: string;
    feed: RefreshSource;
    scheduled: boolean;
}

export class FeedRefreshService {
    private readonly pending: RefreshJob[] = [];
    private readonly workers: WorkerPool<RefreshJob>;
    private stopPolling?: () => void;

    constructor(
        private readonly library: {
            connection: Database;
            sources: FeedSourceRepository;
            ingestion: FeedIngestionService;
            servicePolicy: ServicePolicy;
            readers: ReaderChanges;
            xMirrors: XMirrors;
        },
        private readonly clients: FeedClients,
        concurrency = 3,
        private readonly maxPending = library.servicePolicy
            .maxPendingRefreshes ?? Number.POSITIVE_INFINITY,
    ) {
        this.workers = new WorkerPool(
            library.connection,
            concurrency,
            () => this.pending.shift(),
            (job) => this.refresh(job),
        );
    }

    start(): void {
        if (this.stopPolling || this.workers.stopped) {
            return;
        }
        const poll = () =>
            this.requestScheduled(this.library.sources.getDueFeedIds());
        this.stopPolling = scheduleWrite(
            this.library.connection,
            30_000,
            poll,
            "now",
        );
    }

    request(feedIds: number[]): RefreshResult {
        return this.enqueue(feedIds, false);
    }

    requestScheduled(feedIds: number[]): RefreshResult {
        return this.enqueue(feedIds, true);
    }

    private enqueue(feedIds: number[], scheduled: boolean): RefreshResult {
        if (this.workers.stopped) {
            return { requested: 0, refreshingFeedIds: [] };
        }
        const claims = this.library.sources.claimRefreshes(
            feedIds,
            this.maxPending - this.pending.length,
        );
        const accepted = new Set<number>();
        for (const { refreshId, feedIds: subscriptions, ...feed } of claims) {
            this.pending.push({ refreshId, feed, scheduled });
            for (const id of subscriptions) {
                accepted.add(id);
            }
        }
        this.workers.start();
        return {
            requested: claims.length,
            refreshingFeedIds: feedIds.filter((id) => accepted.has(id)),
        };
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
            const result = await loadFeedSource(
                this.clients,
                feed,
                sources.polling.forSource(feed.id),
                this.library.xMirrors,
            );
            httpStatus = result.httpStatus;
            await this.workers.save(() => {
                sources.polling.saveCooldowns();
                changed = ingestion.completeRefresh(feed.id, {
                    ...result,
                    scheduled,
                    refreshId,
                });
            });
        } catch (error) {
            await this.workers.saveFailure(() => {
                sources.polling.saveCooldowns();
                if (error instanceof FeedRequestDeferred) {
                    if (sources.isCurrentRefresh(feed.id, refreshId)) {
                        sources.polling.defer(feed.id, refreshId, error.until);
                    }
                    return;
                }
                const deliveryError = quotaMessage(error);
                const failure = deliveryError
                    ? {
                          httpStatus,
                          kind: "delivery" as const,
                          message: deliveryError,
                      }
                    : feedReadError(error, httpStatus);
                sources.markFeedFailure(feed.id, {
                    httpStatus: failure.httpStatus,
                    errorKind: failure.kind,
                    error: failure.message.slice(0, 500),
                    refreshId,
                });
            });
        } finally {
            for (const userId of sources.readersForRefresh(feed.id, changed)) {
                readers.publish(userId);
            }
        }
    }

    waitForIdle() {
        return this.workers.waitForIdle();
    }

    stop() {
        this.stopPolling?.();
        const stopped = this.workers.stop();
        for (const job of this.pending.splice(0)) {
            tryMaintenanceWrite(this.library.connection, () =>
                this.library.sources.markFeedFailure(job.feed.id, {
                    refreshId: job.refreshId,
                    httpStatus: null,
                    error: "The refresh stopped because the server shut down. Refresh the feed again.",
                    errorKind: "network",
                }),
            );
        }
        return stopped;
    }
}
