import type { RefreshResult } from "../../../shared/types.js";
import { WorkerPool } from "../../background/workers.js";
import type { XMirrors } from "../../content/x-mirrors.js";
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
    private timer?: NodeJS.Timeout;

    constructor(
        private readonly library: {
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
            concurrency,
            () => this.pending.shift(),
            (job) => this.refresh(job),
        );
    }

    start(): void {
        if (this.timer || this.workers.stopped) {
            return;
        }
        const poll = () =>
            this.requestScheduled(this.library.sources.getDueFeedIds());
        poll();
        this.timer = setInterval(poll, 30_000);
        this.timer.unref();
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
        const available = this.maxPending - this.pending.length;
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
                this.pending.push({ refreshId, feed, scheduled });
                requested++;
                for (const id of subscriptions) {
                    accepted.add(id);
                }
            }
        }
        this.workers.start();
        return {
            requested,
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
            changed = ingestion.completeRefresh(feed.id, {
                ...result,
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
            const failure = feedReadError(error, httpStatus);
            sources.markFeedFailure(feed.id, {
                httpStatus: failure.httpStatus,
                errorKind: failure.kind,
                error: failure.message.slice(0, 500),
                refreshId,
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
        clearInterval(this.timer);
        const stopped = this.workers.stop();
        for (const job of this.pending.splice(0)) {
            this.library.sources.markFeedFailure(job.feed.id, {
                refreshId: job.refreshId,
                httpStatus: null,
                error: "The refresh stopped because the server shut down. Refresh the feed again.",
                errorKind: "network",
            });
        }
        return stopped;
    }
}
