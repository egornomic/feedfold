import { randomUUID } from "node:crypto";
import type Sqlite from "better-sqlite3";
import type { FeedPollIntervalMinutes } from "../../../shared/reading-options.js";
import type { FeedErrorKind, WebFeedConfig } from "../../../shared/types.js";
import { accountActivityCutoff } from "../../account-activity.js";
import { parseArticleMedia } from "../../queries/article-fields.js";
import { now, writeTransaction } from "../../sqlite.js";
import { FeedPollingPolicy } from "./polling-policy.js";
import {
    failureRetryAt,
    sourcePollInterval,
    staggeredPollAt,
} from "./schedule.js";
import type {
    FeedRecord,
    ParsedArticle,
    ParsedFeed,
    RefreshCandidate,
} from "./types.js";

type RefreshRow = Pick<FeedRecord, "id" | "feedUrl" | "etag"> & {
    feedIds: string;
    webConfig: string | null;
};

export interface SourceSubscription {
    feedId: number;
    userId: number;
    initialized: boolean;
}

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
        const value = this.sqlite
            .prepare("SELECT source_id FROM feeds WHERE id = ?")
            .pluck()
            .get(feedId);
        return value === undefined ? 0 : Number(value);
    }

    getRefreshCandidates(feedIds: number[]): RefreshCandidate[] {
        if (feedIds.length === 0) {
            return [];
        }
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

    listDeliverableSourceSubscriptions(sourceId: number): SourceSubscription[] {
        return this.sqlite
            .prepare(
                `SELECT id AS feedId, user_id AS userId, initialized_at IS NOT NULL AS initialized
                 FROM feeds WHERE source_id = ? AND paused = 0 ORDER BY id`,
            )
            .all(sourceId) as SourceSubscription[];
    }

    recordDeliveryError(feedId: number, message: string): void {
        this.sqlite
            .prepare("UPDATE feeds SET delivery_error = ? WHERE id = ?")
            .run(message, feedId);
    }

    markSubscriptionInitialized(feedId: number, initializedAt: string): void {
        this.sqlite
            .prepare(
                "UPDATE feeds SET delivery_error = NULL, initialized_at = COALESCE(initialized_at, ?) WHERE id = ?",
            )
            .run(initializedAt, feedId);
    }

    subscriptionNeedsRefresh(feedId: number): boolean {
        return (
            this.sqlite
                .prepare("SELECT initialized_at FROM feeds WHERE id = ?")
                .pluck()
                .get(feedId) === null
        );
    }

    hasSnapshot(sourceId: number): boolean {
        return (
            this.sqlite
                .prepare("SELECT 1 FROM source_snapshots WHERE source_id = ?")
                .get(sourceId) !== undefined
        );
    }

    publishedSnapshot(feedUrl: string): ParsedFeed | null {
        const source = this.sqlite
            .prepare<
                [string],
                { id: number; title: string; siteUrl: string | null }
            >(
                `SELECT id, title, site_url AS siteUrl FROM feed_sources
                 JOIN source_snapshots ON source_id = feed_sources.id
                 WHERE source_kind = 'published' AND feed_url = ?`,
            )
            .get(feedUrl);
        if (!source) {
            return null;
        }
        const articles = this.sqlite
            .prepare<[number], ParsedArticle & { mediaJson: string | null }>(
                `SELECT external_id AS externalId, title, url, author, published_at AS publishedAt,
                    summary, image_url AS imageUrl, media_json AS mediaJson, NULL AS feedContentHtml,
                    x_post_kind AS xPostKind, x_thread_id AS xThreadId, x_repost_sort_at AS xRepostSortAt
                 FROM source_entries JOIN articles ON articles.id = source_entries.article_id
                 WHERE source_entries.source_id = ? ORDER BY source_entries.position`,
            )
            .all(source.id)
            .map(({ mediaJson, ...article }) => ({
                ...article,
                media: parseArticleMedia(mediaJson),
            }));
        return { title: source.title, siteUrl: source.siteUrl, articles };
    }

    updateFromParsedFeed(sourceId: number, parsed: ParsedFeed): void {
        const timestamp = now();
        if (parsed.siteUrl) {
            this.sqlite
                .prepare(
                    "UPDATE feeds SET site_url = NULL WHERE source_id = ? AND site_url IS NOT NULL",
                )
                .run(sourceId);
        }
        this.sqlite
            .prepare(
                `UPDATE feeds
         SET title = ?, updated_at = ?
         WHERE source_id = ?
           AND title = (SELECT feed_url FROM feed_sources WHERE id = ?)`,
            )
            .run(parsed.title, timestamp, sourceId, sourceId);
        this.sqlite
            .prepare(
                `UPDATE feed_sources
         SET title = ?, site_url = COALESCE(?, site_url),
             updated_at = ?, publisher_hints = ?
         WHERE id = ?`,
            )
            .run(
                parsed.title,
                parsed.siteUrl,
                timestamp,
                JSON.stringify({
                    ttl: parsed.ttl,
                    skipHours: parsed.skipHours,
                    skipDays: parsed.skipDays,
                }),
                sourceId,
            );
    }

    completeSuccessfulRefresh(
        sourceId: number,
        input: {
            httpStatus: number;
            etag: string | null;
            scheduled: boolean;
            webMatchCount?: number;
        },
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
             last_http_status = ?, last_error_kind = NULL, last_error = NULL,
             poll_interval_minutes = ?, next_poll_at = ?,
             last_match_count = COALESCE(?, last_match_count) WHERE id = ?`,
            )
            .run(
                completedAt,
                completedAt,
                input.httpStatus,
                pollIntervalMinutes,
                nextPollAt,
                input.webMatchCount ?? null,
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
            errorKind: FeedErrorKind;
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
            const source = this.sqlite
                .prepare(
                    `SELECT poll_interval_minutes AS interval,
             COALESCE(last_success_at, created_at) AS outageStartedAt
           FROM feed_sources WHERE id = ?`,
                )
                .get(sourceId) as {
                interval: FeedPollIntervalMinutes;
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
                    ),
                ),
            ).toISOString();
            this.sqlite
                .prepare(
                    `UPDATE feed_sources
           SET refresh_id = NULL, refresh_worker = NULL, last_http_status = ?, last_error_kind = ?,
               last_error = ?, next_poll_at = ?,
               last_match_count = CASE WHEN ? = 'selection_broken' THEN 0 ELSE last_match_count END
           WHERE id = ?`,
                )
                .run(
                    input.httpStatus,
                    input.errorKind,
                    input.error,
                    nextPollAt,
                    input.errorKind,
                    sourceId,
                );
        });
    }
}
