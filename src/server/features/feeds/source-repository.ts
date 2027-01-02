import { randomUUID } from "node:crypto";
import type Sqlite from "better-sqlite3";
import type { WebFeedConfig } from "../../../shared/api/web-feeds.js";
import type { FeedPollIntervalMinutes } from "../../../shared/feed-options.js";
import type { FeedErrorKind } from "../../../shared/types.js";
import { accountActivityCutoff } from "../../account-activity.js";
import { now, writeTransaction } from "../../sqlite.js";
import { FeedPollingPolicy } from "./polling-policy.js";
import type { FeedResponse } from "./publication.js";
import { feedSubscription } from "./queries.js";
import {
    failureRetryAt,
    sourcePollInterval,
    staggeredPollAt,
} from "./schedule.js";

export type RefreshSource = {
    id: number;
    feedUrl: string;
    etag: string | null;
} & (
    | { sourceKind: "published"; webConfig: null }
    | { sourceKind: "web"; webConfig: WebFeedConfig }
);

type RefreshCandidate = RefreshSource & { feedIds: number[] };

type RefreshRow = Pick<RefreshSource, "id" | "feedUrl" | "etag"> & {
    feedIds: string;
    webConfig: string | null;
};

export class FeedSourceRepository {
    readonly polling: FeedPollingPolicy;

    constructor(
        private readonly sqlite: Sqlite.Database,
        private readonly accountActivityWindowDays: number | null,
        private readonly workerId: number,
    ) {
        this.polling = new FeedPollingPolicy(sqlite);
    }

    sourceIdForFeed(feedId: number): number {
        return feedSubscription(this.sqlite, feedId).sourceId;
    }

    getRefreshCandidates(feedIds: number[]): RefreshCandidate[] {
        const rows = this.sqlite
            .prepare<[string], RefreshRow>(
                `SELECT feed_sources.id, feed_sources.feed_url AS feedUrl,
                        source_snapshots.etag, feed_sources.web_config AS webConfig,
                        json_group_array(feeds.id) AS feedIds
                 FROM json_each(?) requested JOIN feeds ON feeds.id = requested.value
                 JOIN feed_sources ON feed_sources.id = feeds.source_id
                 LEFT JOIN source_snapshots ON source_snapshots.source_id = feed_sources.id
                 GROUP BY feed_sources.id ORDER BY min(requested.key)`,
            )
            .all(JSON.stringify(feedIds));
        return rows.map(
            ({ webConfig, feedIds, ...source }): RefreshCandidate => {
                const base = {
                    ...source,
                    feedIds: JSON.parse(feedIds) as number[],
                };
                return webConfig === null
                    ? { ...base, sourceKind: "published", webConfig: null }
                    : {
                          ...base,
                          sourceKind: "web",
                          webConfig: JSON.parse(webConfig) as WebFeedConfig,
                      };
            },
        );
    }

    // Expose the batch to the queue only after every claim has committed.
    // Otherwise an interrupted request can leave feeds marked as refreshing
    // without a worker to finish them.
    claimRefreshes(feedIds: number[], limit: number) {
        if (!feedIds.length || limit <= 0) {
            return [];
        }
        return writeTransaction(this.sqlite, () => {
            const claims: (RefreshCandidate & { refreshId: string })[] = [];
            for (const feed of this.getRefreshCandidates(feedIds)) {
                const refreshId = this.claimRefresh(feed.id);
                if (refreshId) {
                    claims.push({ ...feed, refreshId });
                }
                if (claims.length >= limit) {
                    break;
                }
            }
            return claims;
        });
    }

    getDueFeedIds(at = now()): number[] {
        const activityJoin =
            this.accountActivityWindowDays === null
                ? ""
                : "JOIN users ON users.id = feeds.user_id AND users.last_active_at > ?";
        const values =
            this.accountActivityWindowDays === null
                ? [at]
                : [
                      accountActivityCutoff(at, this.accountActivityWindowDays),
                      at,
                  ];
        return (
            this.sqlite
                .prepare(
                    `SELECT MIN(feeds.id) AS id
           FROM feed_sources
           JOIN feeds ON feeds.source_id = feed_sources.id AND feeds.paused = 0
           ${activityJoin}
           WHERE feed_sources.refresh_id IS NULL
             AND (feed_sources.next_poll_at IS NULL OR feed_sources.next_poll_at <= ?)
           GROUP BY feed_sources.id
           ORDER BY COALESCE(feed_sources.next_poll_at, feed_sources.created_at)`,
                )
                .all(...values) as Array<{ id: number }>
        ).map((row) => row.id);
    }

    // A single publisher request serves every subscription. Clearing the
    // claim cancels queued work and makes a late response harmless.
    claimRefresh(sourceId: number): string | null {
        const refreshId = randomUUID();
        const result = this.sqlite
            .prepare(
                "UPDATE feed_sources SET refresh_id = ?, refresh_worker = ? WHERE id = ? AND refresh_id IS NULL",
            )
            .run(refreshId, this.workerId, sourceId);
        return result.changes ? refreshId : null;
    }

    isCurrentRefresh(sourceId: number, refreshId: string): boolean {
        return (
            this.sqlite
                .prepare(
                    "SELECT 1 FROM feed_sources WHERE id = ? AND refresh_id = ?",
                )
                .get(sourceId, refreshId) !== undefined
        );
    }

    readersForRefresh(
        sourceId: number,
        changed: ReadonlySet<number> | null,
    ): number[] {
        // A correction can affect a bookmark or an earlier delivery even
        // after its reader has stopped following this source.
        return this.sqlite
            .prepare(
                `SELECT user_id FROM feeds WHERE source_id = ?
                 UNION
                 SELECT user_id FROM library_articles
                 WHERE article_id IN (SELECT value FROM json_each(?))`,
            )
            .pluck()
            .all(
                sourceId,
                changed?.size ? JSON.stringify([...changed]) : "[]",
            ) as number[];
    }

    hasSnapshot(sourceId: number): boolean {
        return (
            this.sqlite
                .prepare("SELECT 1 FROM source_snapshots WHERE source_id = ?")
                .get(sourceId) !== undefined
        );
    }

    completeSuccessfulRefresh(
        sourceId: number,
        input: FeedResponse & { scheduled: boolean },
    ): void {
        const completedAt = now();
        const previous = this.sqlite
            .prepare(
                "SELECT poll_interval_minutes AS interval, " +
                    "last_success_at AS success FROM feed_sources WHERE id = ?",
            )
            .get(sourceId) as {
            interval: FeedPollIntervalMinutes;
            success: string | null;
        };
        const currentInterval = previous.interval;
        const pollIntervalMinutes = input.scheduled
            ? sourcePollInterval(
                  this.sqlite,
                  sourceId,
                  currentInterval,
                  completedAt,
              )
            : currentInterval;
        const completed = Date.parse(completedAt);

        this.polling.finishAttempt(sourceId, completed);
        // Align once on initialization/interval changes; subsequent checks
        // advance along the same grid.
        const after =
            previous.success === null || currentInterval !== pollIntervalMinutes
                ? completed + pollIntervalMinutes * 60_000
                : completed;
        const nextPollAt = new Date(
            this.polling.nextPollAt(
                sourceId,
                staggeredPollAt(sourceId, pollIntervalMinutes, after),
            ),
        ).toISOString();
        this.sqlite
            .prepare(
                `UPDATE feed_sources
         SET refresh_id = NULL, refresh_worker = NULL, last_success_at = ?,
             last_attempt_at = COALESCE(last_attempt_at, ?),
             last_http_status = ?, last_error_kind = NULL, last_error = NULL, delivery_error = NULL,
             poll_interval_minutes = ?, next_poll_at = ? WHERE id = ?`,
            )
            .run(
                completedAt,
                completedAt,
                input.httpStatus,
                pollIntervalMinutes,
                nextPollAt,
                sourceId,
            );
        if (input.httpStatus === 304 && input.etag !== null) {
            this.sqlite
                .prepare(
                    "UPDATE source_snapshots SET etag = ? WHERE source_id = ?",
                )
                .run(input.etag, sourceId);
        }
    }

    markFeedFailure(
        sourceId: number,
        input: {
            httpStatus: number | null;
            error: string;
            errorKind: FeedErrorKind | "delivery";
            refreshId?: string;
        },
    ): void {
        writeTransaction(this.sqlite, () => {
            if (
                input.refreshId !== undefined &&
                !this.isCurrentRefresh(sourceId, input.refreshId)
            ) {
                return;
            }
            const completed = Date.now();
            // A library-wide storage failure has no publisher error kind.
            // Write one message even when thousands of readers share a source.
            const kind =
                input.errorKind === "delivery" ? null : input.errorKind;
            const source = this.sqlite
                .prepare(
                    `SELECT poll_interval_minutes AS interval,
             last_error IS NULL AND delivery_error IS NULL AS firstFailure,
             COALESCE(last_success_at, created_at) AS outageStartedAt
           FROM feed_sources WHERE id = ?`,
                )
                .get(sourceId) as {
                interval: FeedPollIntervalMinutes;
                firstFailure: number;
                outageStartedAt: string;
            };

            this.polling.finishAttempt(sourceId, completed);
            const nextPollAt = new Date(
                this.polling.nextPollAt(
                    sourceId,
                    failureRetryAt(
                        source.interval,
                        Date.parse(source.outageStartedAt),
                        completed,
                        source.firstFailure ? input.httpStatus : null,
                    ),
                ),
            ).toISOString();
            this.sqlite
                .prepare(
                    `UPDATE feed_sources
           SET refresh_id = NULL, refresh_worker = NULL, last_http_status = ?, last_error_kind = ?,
               last_error = ?, delivery_error = ?, next_poll_at = ?,
               last_match_count = CASE WHEN ? = 'selection_broken' THEN 0 ELSE last_match_count END
           WHERE id = ?`,
                )
                .run(
                    input.httpStatus,
                    kind,
                    kind === null ? null : input.error,
                    kind === null ? input.error : null,
                    nextPollAt,
                    kind,
                    sourceId,
                );
        });
    }
}
