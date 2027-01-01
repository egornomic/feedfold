import { useMutation, useQuery } from "@tanstack/react-query";
import {
    AlertTriangle,
    CheckCircle2,
    LoaderCircle,
    Pause,
    Play,
    RefreshCw,
} from "lucide-react";
import { feedScope } from "../../../shared/app-routes";
import type { BootstrapData, Feed } from "../../../shared/types";
import type { XPostOptions } from "../../../shared/x";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { inheritedOrderOptions } from "../../library/ordering-options";
import { UnreadIndicator } from "../../library/unread-indicator";
import type { LibraryMutations } from "../../library/use-library";
import { DialogError } from "../../ui/dialog";
import { DropdownSelect } from "../../ui/dropdown";
import { formatNumber } from "../../ui/number-format";
import { ShortsChoice, XPostChoices } from "./feed-choices";
import { FeedLink } from "./feed-entries-preview";
import { feedStatusLabel, visibleFeedStatus } from "./feed-filters";
import { formatDate, formatRefreshInterval } from "./feed-format";
import { useRefreshFeeds } from "./refresh";

export function FeedSettingsPanel({
    feed: initial,
    mutations,
    bootstrap,
    onClose,
    showToast,
}: {
    feed: Feed;
    mutations: LibraryMutations;
    bootstrap: BootstrapData;
    onClose: () => void;
    showToast: (message: string) => void;
}) {
    const refresh = useRefreshFeeds();
    const details = useQuery({
        queryKey: ["reader", "feed", initial.id],
        queryFn: () => api.feed(initial.id),
        // Another session can change the subscription between dialog visits.
        gcTime: 0,
    });
    const feed = details.data ?? initial;
    const action = useMutation({
        mutationFn: async (
            change:
                | "refresh"
                | "togglePause"
                | { sortDirection: Feed["sortDirection"] }
                | { includeShorts: boolean }
                | { xPosts: XPostOptions },
        ) => {
            if (change === "refresh") {
                await refresh(feedScope(feed.id));
                await details.refetch();
                return;
            }

            const input =
                change === "togglePause" ? { paused: !feed.paused } : change;
            const updated = await mutations.updateFeed(feed.id, input);
            if ("paused" in input) {
                showToast(
                    updated.paused
                        ? `Paused ${updated.title}`
                        : `Resumed ${updated.title}`,
                );
            } else if ("includeShorts" in input) {
                showToast(
                    input.includeShorts
                        ? "New Shorts included"
                        : "New Shorts excluded",
                );
            } else {
                showToast(
                    "xPosts" in input
                        ? "Post preferences saved"
                        : "Direction saved",
                );
            }
        },
    });
    const disabled = details.isPending || action.isPending;
    const busy = action.isPending ? action.variables : undefined;
    const { includeShorts, xPosts } =
        typeof busy === "object" ? { ...feed, ...busy } : feed;
    const error = action.error ?? details.error;
    const status = visibleFeedStatus(feed);
    const statusLabel = feedStatusLabel(feed, status);

    return (
        <>
            <div
                className="management-dialog-body feed-settings-body"
                aria-busy={disabled}
            >
                <div className="feed-settings-summary">
                    <span
                        className={
                            "feed-settings-status" +
                            `${status === "needs_attention" ? " has-error" : ""}`
                        }
                    >
                        {status === "needs_attention" ? (
                            <AlertTriangle aria-hidden="true" size={15} />
                        ) : (
                            <CheckCircle2 aria-hidden="true" size={15} />
                        )}
                        {statusLabel}
                    </span>
                    <span>
                        <strong>{formatNumber(feed.totalCount)}</strong>{" "}
                        {feed.totalCount === 1 ? "article" : "articles"}
                    </span>
                    <UnreadIndicator
                        variant="summary"
                        count={feed.unreadCount}
                    />
                </div>

                {includeShorts !== undefined && (
                    <ShortsChoice
                        editing
                        value={includeShorts}
                        disabled={disabled}
                        onChange={(includeShorts) =>
                            action.mutate({ includeShorts })
                        }
                    />
                )}
                {xPosts && (
                    <XPostChoices
                        editing
                        value={xPosts}
                        disabled={disabled}
                        onChange={(xPosts) => action.mutate({ xPosts })}
                    />
                )}
                <dl className="feed-settings-list">
                    <div>
                        <dt>Direction</dt>
                        <dd>
                            <DropdownSelect
                                ariaLabel="Direction"
                                disabled={disabled}
                                value={feed.sortDirection ?? ""}
                                options={
                                    inheritedOrderOptions(
                                        bootstrap,
                                        feed.folderId,
                                        "feed",
                                    ).direction
                                }
                                onChange={(value) =>
                                    action.mutate({
                                        sortDirection:
                                            value === "oldest" ||
                                            value === "newest"
                                                ? value
                                                : null,
                                    })
                                }
                            />
                        </dd>
                    </div>
                    <div>
                        <dt>
                            {feed.sourceKind === "web" ? "Webpage" : "Website"}
                        </dt>
                        <dd>
                            {feed.siteUrl ? (
                                <FeedLink href={feed.siteUrl} iconSize={14} />
                            ) : (
                                <span className="muted">Not provided</span>
                            )}
                        </dd>
                    </div>
                    {!feed.xPosts && (
                        <div>
                            <dt>
                                {feed.sourceKind === "web"
                                    ? "Page URL"
                                    : "Feed URL"}
                            </dt>
                            <dd>
                                <FeedLink href={feed.feedUrl} iconSize={14} />
                            </dd>
                        </div>
                    )}
                    <div>
                        <dt>Subscribed</dt>
                        <dd>{formatDate(feed.createdAt)}</dd>
                    </div>
                    <div>
                        <dt>Refresh interval</dt>
                        <dd>
                            Every{" "}
                            {formatRefreshInterval(feed.pollIntervalMinutes)}
                        </dd>
                    </div>
                    <div>
                        <dt>Last attempted refresh</dt>
                        <dd>{formatDate(feed.lastAttemptAt)}</dd>
                    </div>
                    <div>
                        <dt>Last successful refresh</dt>
                        <dd>{formatDate(feed.lastSuccessAt)}</dd>
                    </div>
                    <div>
                        <dt>Next scheduled refresh</dt>
                        <dd>
                            {feed.paused
                                ? "Paused"
                                : formatDate(feed.nextPollAt)}
                        </dd>
                    </div>
                    <div>
                        <dt>Last HTTP response</dt>
                        <dd>{feed.lastHttpStatus ?? "No response recorded"}</dd>
                    </div>
                    {feed.sourceKind === "web" ? (
                        <div>
                            <dt>Entries found on last success</dt>
                            <dd>
                                {feed.lastMatchCount === null
                                    ? "No successful refresh yet"
                                    : formatNumber(feed.lastMatchCount)}
                            </dd>
                        </div>
                    ) : null}
                </dl>

                {feed.deliveryError ? (
                    <DialogError message={feed.deliveryError} />
                ) : null}
                {feed.lastError ? (
                    <DialogError message={feed.lastError} />
                ) : null}
                {error ? <DialogError message={errorMessage(error)} /> : null}
            </div>
            <footer className="management-dialog-footer">
                <div>
                    {bootstrap.capabilities.manualRefresh ? (
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={disabled || feed.paused}
                            onClick={() => action.mutate("refresh")}
                        >
                            {busy === "refresh" ? (
                                <LoaderCircle
                                    className="spin"
                                    aria-hidden="true"
                                    size={15}
                                />
                            ) : (
                                <RefreshCw aria-hidden="true" size={15} />
                            )}
                            Refresh feed
                        </button>
                    ) : null}
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={disabled}
                        onClick={() => action.mutate("togglePause")}
                    >
                        {busy === "togglePause" ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : feed.paused ? (
                            <Play aria-hidden="true" size={15} />
                        ) : (
                            <Pause aria-hidden="true" size={15} />
                        )}
                        {feed.paused ? "Resume feed" : "Pause feed"}
                    </button>
                </div>
                <button
                    className="primary-button"
                    type="button"
                    onClick={onClose}
                >
                    Close
                </button>
            </footer>
        </>
    );
}
