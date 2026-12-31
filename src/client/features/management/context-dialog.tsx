import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    Check,
    CheckCircle2,
    ExternalLink,
    Folder,
    LoaderCircle,
    MousePointer2,
    Pause,
    Play,
    RefreshCw,
    Rss,
    Trash2,
    X,
} from "lucide-react";
import {
    type FormEvent,
    lazy,
    type ReactNode,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";
import type {
    BootstrapData,
    Feed,
    Folder as FolderType,
    WebFeedAnalysis,
} from "../../../shared/types";
import type { XPostOptions } from "../../../shared/x";
import { api, errorMessage } from "../../api/api";
import { useRequestMutation } from "../../api/use-request-mutation";
import { Modal, useDialog } from "../../ui/dialog";
import { DropdownSelect } from "../../ui/dropdown";
import { formatNumber } from "../../ui/number-format";
import { FeedPreviewSkeleton } from "../feeds/feed-entries-preview";
import { FEED_STATUS_LABELS, visibleFeedStatus } from "../feeds/feed-filters";
import type { ManagementRequest } from "../feeds/feed-management";
import { folderPathLabel } from "../feeds/folder-hierarchy";
import { XPostChoices } from "../feeds/x-post-choices";
import { inheritedOrderOptions } from "../reader/ordering-options";
import type { ReaderDataMutations } from "../reader/reader-data";
import { UnreadIndicator } from "../reader/unread-indicator";
import { formatDate, formatRefreshInterval } from "./shared";
import "./dialogs.css";

const WebFeedSetup = lazy(async () => ({
    default: (await import("../feeds/web-feed-setup")).WebFeedSetup,
}));
const FolderForm = lazy(async () => ({
    default: (await import("../feeds/folder-form")).FolderForm,
}));
const RuleForm = lazy(async () => ({
    default: (await import("../rules/rule-form")).RuleForm,
}));

function DialogHeading({
    icon,
    title,
    detail,
    onClose,
}: {
    icon: ReactNode;
    title: string;
    detail: string;
    onClose: () => void;
}) {
    return (
        <header className="management-dialog-heading">
            <span className="dialog-icon" aria-hidden="true">
                {icon}
            </span>
            <div>
                <h2 id="management-dialog-title">{title}</h2>
                <p>{detail}</p>
            </div>
            <button
                className="icon-button"
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
            >
                <X aria-hidden="true" size={18} />
            </button>
        </header>
    );
}

function DialogError({ message }: { message: string }) {
    return (
        <p className="management-dialog-error" role="alert">
            <AlertTriangle aria-hidden="true" size={16} />
            {message}
        </p>
    );
}

function FeedSettingsPanel({
    feed,
    mutations,
    bootstrap,
    onClose,
    onRefresh,
    showToast,
}: {
    feed: Feed;
    mutations: ReaderDataMutations;
    bootstrap: BootstrapData;
    onClose: () => void;
    onRefresh: (feedId: number) => Promise<void>;
    showToast: (message: string) => void;
}) {
    const client = useQueryClient();
    const detailsQuery = useQuery({
        queryKey: ["reader", "feed", feed.id],
        queryFn: () => api.feed(feed.id),
    });
    const details = detailsQuery.data ?? feed;
    const loading = detailsQuery.isPending;
    const [busy, setBusy] = useState<"pause" | "refresh" | "settings" | null>(
        null,
    );
    const [actionError, setError] = useState<string | null>(null);
    const error =
        actionError ??
        (detailsQuery.error ? errorMessage(detailsQuery.error) : null);

    const updateFeed = async (
        input:
            | { paused: boolean }
            | { sortDirection: Feed["sortDirection"] }
            | { xPosts: XPostOptions },
    ) => {
        setBusy("paused" in input ? "pause" : "settings");
        setError(null);
        try {
            const updated = await mutations.updateFeed(details.id, input);
            client.setQueryData(["reader", "feed", feed.id], updated);
            showToast(
                "xPosts" in input
                    ? "Post preferences saved"
                    : "sortDirection" in input
                      ? "Direction saved"
                      : updated.paused
                        ? `Paused ${updated.title}`
                        : `Resumed ${updated.title}`,
            );
        } catch (caught) {
            setError(errorMessage(caught));
        } finally {
            setBusy(null);
        }
    };

    const refresh = async () => {
        setBusy("refresh");
        setError(null);
        try {
            await onRefresh(details.id);
            await detailsQuery.refetch();
        } catch (caught) {
            setError(errorMessage(caught));
        } finally {
            setBusy(null);
        }
    };

    const status = visibleFeedStatus(details);
    const statusLabel =
        status !== "needs_attention"
            ? FEED_STATUS_LABELS[status]
            : details.lastErrorKind === "selection_broken"
              ? "Selection needs repair"
              : details.lastErrorKind
                ? "Refresh failed"
                : "Delivery blocked";

    return (
        <>
            <div
                className="management-dialog-body feed-settings-body"
                aria-busy={loading}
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
                        <strong>{formatNumber(details.totalCount)}</strong>{" "}
                        {details.totalCount === 1 ? "article" : "articles"}
                    </span>
                    <UnreadIndicator
                        variant="summary"
                        count={details.unreadCount}
                    />
                </div>

                {details.xPosts && (
                    <XPostChoices
                        editing
                        value={details.xPosts}
                        disabled={busy !== null || loading}
                        onChange={(xPosts) => void updateFeed({ xPosts })}
                    />
                )}
                <dl className="feed-settings-list">
                    <div>
                        <dt>Direction</dt>
                        <dd>
                            <DropdownSelect
                                ariaLabel="Direction"
                                disabled={busy !== null || loading}
                                value={details.sortDirection ?? ""}
                                options={
                                    inheritedOrderOptions(
                                        bootstrap,
                                        details.folderId,
                                        "feed",
                                    ).direction
                                }
                                onChange={(value) =>
                                    void updateFeed({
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
                            {details.sourceKind === "web"
                                ? "Webpage"
                                : "Website"}
                        </dt>
                        <dd>
                            {details.siteUrl ? (
                                <a
                                    href={details.siteUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    {details.siteUrl}
                                    <ExternalLink
                                        aria-hidden="true"
                                        size={14}
                                    />
                                </a>
                            ) : (
                                <span className="muted">Not provided</span>
                            )}
                        </dd>
                    </div>
                    {!details.xPosts && (
                        <div>
                            <dt>
                                {details.sourceKind === "web"
                                    ? "Page URL"
                                    : "Feed URL"}
                            </dt>
                            <dd>
                                <a
                                    href={details.feedUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    {details.feedUrl}
                                    <ExternalLink
                                        aria-hidden="true"
                                        size={14}
                                    />
                                </a>
                            </dd>
                        </div>
                    )}
                    <div>
                        <dt>Subscribed</dt>
                        <dd>{formatDate(details.createdAt)}</dd>
                    </div>
                    <div>
                        <dt>Refresh interval</dt>
                        <dd>
                            Every{" "}
                            {formatRefreshInterval(details.pollIntervalMinutes)}
                        </dd>
                    </div>
                    <div>
                        <dt>Last attempted refresh</dt>
                        <dd>{formatDate(details.lastAttemptAt)}</dd>
                    </div>
                    <div>
                        <dt>Last successful refresh</dt>
                        <dd>{formatDate(details.lastSuccessAt)}</dd>
                    </div>
                    <div>
                        <dt>Next scheduled refresh</dt>
                        <dd>
                            {details.paused
                                ? "Paused"
                                : formatDate(details.nextPollAt)}
                        </dd>
                    </div>
                    <div>
                        <dt>Last HTTP response</dt>
                        <dd>
                            {details.lastHttpStatus ?? "No response recorded"}
                        </dd>
                    </div>
                    {details.sourceKind === "web" ? (
                        <div>
                            <dt>Entries found on last success</dt>
                            <dd>
                                {details.lastMatchCount === null
                                    ? "No successful refresh yet"
                                    : formatNumber(details.lastMatchCount)}
                            </dd>
                        </div>
                    ) : null}
                </dl>

                {details.deliveryError ? (
                    <DialogError message={details.deliveryError} />
                ) : null}
                {details.lastError ? (
                    <DialogError message={details.lastError} />
                ) : null}
                {error ? <DialogError message={error} /> : null}
            </div>
            <footer className="management-dialog-footer">
                <div>
                    {bootstrap.capabilities.manualRefresh ? (
                        <button
                            className="secondary-button"
                            type="button"
                            disabled={
                                busy !== null || loading || details.paused
                            }
                            onClick={() => void refresh()}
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
                        disabled={busy !== null || loading}
                        onClick={() =>
                            void updateFeed({ paused: !details.paused })
                        }
                    >
                        {busy === "pause" ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : details.paused ? (
                            <Play aria-hidden="true" size={15} />
                        ) : (
                            <Pause aria-hidden="true" size={15} />
                        )}
                        {details.paused ? "Resume feed" : "Pause feed"}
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

type WebFeedSelectionState =
    | { phase: "loading" }
    | { phase: "load-failed"; error: string }
    | {
          phase: "choosing";
          analysis: WebFeedAnalysis;
          selectedCandidateId: string | null;
          error: string | null;
      }
    | {
          phase: "saving";
          analysis: WebFeedAnalysis;
          selectedCandidateId: string;
      };

function WebFeedSelectionPanel({
    feed,
    mutations,
    onClose,
    showToast,
}: {
    feed: Feed;
    mutations: ReaderDataMutations;
    onClose: () => void;
    showToast: (message: string) => void;
}) {
    const { run: mutateRequest } = useRequestMutation();
    const [state, setState] = useState<WebFeedSelectionState>({
        phase: "loading",
    });
    const loading = state.phase === "loading";
    const saving = state.phase === "saving";
    const analysis =
        state.phase === "choosing" || saving ? state.analysis : null;
    const selectedCandidateId =
        state.phase === "choosing" || saving ? state.selectedCandidateId : null;
    const error =
        state.phase === "load-failed" || state.phase === "choosing"
            ? state.error
            : null;

    const loadPage = useCallback(async () => {
        setState({ phase: "loading" });
        try {
            const result = await mutateRequest(() =>
                api.analyzeWebFeed(feed.id),
            );
            setState({
                phase: "choosing",
                analysis: result,
                selectedCandidateId:
                    result.selectedCandidateId ??
                    result.suggestedCandidateIds[0] ??
                    null,
                error: null,
            });
        } catch (caught) {
            setState({ phase: "load-failed", error: errorMessage(caught) });
        }
    }, [feed.id, mutateRequest]);

    useEffect(() => {
        void loadPage();
    }, [loadPage]);

    const saveSelection = async () => {
        if (state.phase !== "choosing") {
            return;
        }
        const { analysis, selectedCandidateId } = state;
        const candidate = analysis.candidates.find(
            (item) => item.id === selectedCandidateId,
        );
        if (!candidate) {
            return;
        }
        setState({
            phase: "saving",
            analysis,
            selectedCandidateId: candidate.id,
        });
        try {
            const updated = await mutations.updateWebFeedSelection(
                feed.id,
                candidate.config,
            );
            showToast(`Page selection updated for ${updated.title}`);
            onClose();
        } catch (caught) {
            setState({
                phase: "choosing",
                analysis,
                selectedCandidateId: candidate.id,
                error: errorMessage(caught),
            });
        }
    };

    return (
        <>
            <div
                className="management-dialog-body web-feed-selection-dialog"
                aria-busy={loading || saving}
            >
                {loading ? (
                    <div className="feed-preview-loading" role="status">
                        <span>
                            Reloading the page and finding repeated entries…
                        </span>
                        <FeedPreviewSkeleton web />
                    </div>
                ) : analysis ? (
                    <>
                        {!analysis.savedSelectionMatched ? (
                            <p className="web-feed-repair-notice" role="status">
                                <AlertTriangle aria-hidden="true" size={16} />
                                This page has changed, so the saved selection no
                                longer finds entries. Choose a new group to
                                repair the feed. Saved articles will remain in
                                its history.
                            </p>
                        ) : null}
                        <WebFeedSetup
                            analysis={analysis}
                            selectedCandidateId={selectedCandidateId}
                            disabled={saving}
                            onSelect={(candidateId: string | null) =>
                                setState((current) =>
                                    current.phase === "choosing"
                                        ? {
                                              ...current,
                                              selectedCandidateId: candidateId,
                                          }
                                        : current,
                                )
                            }
                        />
                    </>
                ) : null}
                {error ? (
                    <>
                        <DialogError message={error} />
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => void loadPage()}
                        >
                            <RefreshCw aria-hidden="true" size={15} />
                            Reload page
                        </button>
                    </>
                ) : null}
            </div>
            <footer className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={saving}
                        onClick={onClose}
                    >
                        Cancel
                    </button>
                    <button
                        className="primary-button"
                        type="button"
                        disabled={loading || saving || !selectedCandidateId}
                        onClick={() => void saveSelection()}
                    >
                        {saving ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : (
                            <Check aria-hidden="true" size={15} />
                        )}
                        {saving ? "Saving selection" : "Save selection"}
                    </button>
                </div>
            </footer>
        </>
    );
}

function RenameFeedForm({
    feed,
    mutations,
    onClose,
    showToast,
}: {
    feed: Feed;
    mutations: ReaderDataMutations;
    onClose: () => void;
    showToast: (message: string) => void;
}) {
    const [title, setTitle] = useState(feed.title);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setSaving(true);
        setError(null);
        try {
            const updated = await mutations.updateFeed(feed.id, {
                title: title.trim(),
            });
            showToast(`Renamed feed to ${updated.title}`);
            onClose();
        } catch (caught) {
            setError(errorMessage(caught));
        } finally {
            setSaving(false);
        }
    };

    return (
        <form
            className="management-dialog-form"
            onSubmit={(event) => void submit(event)}
        >
            <div className="management-dialog-body">
                <label className="field">
                    <span>Feed name</span>
                    <input
                        data-dialog-initial-focus
                        required
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                    />
                    <small>
                        Renaming does not change the feed URL or saved articles.
                    </small>
                </label>
                {error ? <DialogError message={error} /> : null}
            </div>
            <div className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={saving}
                        onClick={onClose}
                    >
                        Cancel
                    </button>
                    <button
                        className="primary-button"
                        type="submit"
                        disabled={saving || !title.trim()}
                    >
                        {saving ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : (
                            <Check aria-hidden="true" size={15} />
                        )}
                        Save name
                    </button>
                </div>
            </div>
        </form>
    );
}

function MoveFeedForm({
    feed,
    folders,
    onMoveFeed,
    onClose,
}: {
    feed: Feed;
    folders: FolderType[];
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    onClose: () => void;
}) {
    const [folderId, setFolderId] = useState<number | null>(feed.folderId);
    const [saving, setSaving] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setSaving(true);
        try {
            if (await onMoveFeed(feed, folderId)) {
                onClose();
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <form
            className="management-dialog-form"
            onSubmit={(event) => void submit(event)}
        >
            <div className="management-dialog-body">
                <div className="field">
                    <span>Folder</span>
                    <DropdownSelect
                        ariaLabel="Folder"
                        initialFocus
                        value={folderId === null ? "" : String(folderId)}
                        options={[
                            { value: "", label: "Top level" },
                            ...folders.map((folder) => ({
                                value: String(folder.id),
                                label: folderPathLabel(folder.id, folders),
                            })),
                        ]}
                        onChange={(value) =>
                            setFolderId(value ? Number(value) : null)
                        }
                    />
                    <small>
                        Choose a folder to move this feed, or choose Top level.
                    </small>
                </div>
            </div>
            <div className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={saving}
                        onClick={onClose}
                    >
                        Cancel
                    </button>
                    <button
                        className="primary-button"
                        type="submit"
                        disabled={saving}
                    >
                        {saving ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : (
                            <Folder aria-hidden="true" size={15} />
                        )}
                        Save folder
                    </button>
                </div>
            </div>
        </form>
    );
}

function AddFeedToFolderForm({
    folder,
    feeds,
    onMoveFeed,
    onClose,
}: {
    folder: FolderType;
    feeds: Feed[];
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    onClose: () => void;
}) {
    const availableFeeds = feeds.filter((feed) => feed.folderId !== folder.id);
    const [feedId, setFeedId] = useState<number | null>(
        availableFeeds[0]?.id ?? null,
    );
    const [saving, setSaving] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const feed = availableFeeds.find(
            (candidate) => candidate.id === feedId,
        );
        if (!feed) {
            return;
        }
        setSaving(true);
        try {
            if (await onMoveFeed(feed, folder.id)) {
                onClose();
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <form
            className="management-dialog-form"
            onSubmit={(event) => void submit(event)}
        >
            <div className="management-dialog-body">
                {availableFeeds.length === 0 ? (
                    <div className="management-dialog-empty">
                        <CheckCircle2 aria-hidden="true" size={20} />
                        <p>Every feed is already in {folder.name}.</p>
                    </div>
                ) : (
                    <div className="field">
                        <span>Feed</span>
                        <DropdownSelect
                            ariaLabel="Feed"
                            initialFocus
                            required
                            value={feedId === null ? "" : String(feedId)}
                            options={availableFeeds.map((feed) => ({
                                value: String(feed.id),
                                label: feed.title,
                            }))}
                            onChange={(value) => setFeedId(Number(value))}
                        />
                        <small>
                            Saving moves the selected feed to {folder.name}.
                        </small>
                    </div>
                )}
            </div>
            <div className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={saving}
                        onClick={onClose}
                    >
                        {availableFeeds.length === 0 ? "Close" : "Cancel"}
                    </button>
                    {availableFeeds.length > 0 ? (
                        <button
                            className="primary-button"
                            type="submit"
                            disabled={saving || feedId === null}
                        >
                            {saving ? (
                                <LoaderCircle
                                    className="spin"
                                    aria-hidden="true"
                                    size={15}
                                />
                            ) : (
                                <Folder aria-hidden="true" size={15} />
                            )}
                            Move to folder
                        </button>
                    ) : null}
                </div>
            </div>
        </form>
    );
}

function UnsubscribeForm({
    feed,
    onClose,
    onUnsubscribe,
}: {
    feed: Feed;
    onClose: () => void;
    onUnsubscribe: (feed: Feed) => Promise<boolean>;
}) {
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        if (await onUnsubscribe(feed)) {
            onClose();
        } else {
            setBusy(false);
        }
    };

    return (
        <form
            className="management-dialog-form"
            onSubmit={(event) => void submit(event)}
        >
            <div className="management-dialog-body unsubscribe-copy">
                <p>
                    Unsubscribing deletes this feed, its stored articles, and
                    rules that apply only to this feed. This cannot be undone.
                </p>
            </div>
            <div className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={busy}
                        onClick={onClose}
                    >
                        Keep feed
                    </button>
                    <button
                        className="danger-button"
                        type="submit"
                        disabled={busy}
                    >
                        {busy ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : (
                            <Trash2 aria-hidden="true" size={15} />
                        )}
                        Unsubscribe from feed
                    </button>
                </div>
            </div>
        </form>
    );
}

function DeleteFolderForm({
    folder,
    mutations,
    onClose,
    showToast,
}: {
    folder: FolderType;
    mutations: ReaderDataMutations;
    onClose: () => void;
    showToast: (message: string) => void;
}) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        try {
            await mutations.deleteFolder(folder.id);
            showToast(`Deleted folder ${folder.name}`);
            onClose();
        } catch (caught) {
            setError(errorMessage(caught));
            setBusy(false);
        }
    };

    return (
        <form
            className="management-dialog-form"
            onSubmit={(event) => void submit(event)}
        >
            <div className="management-dialog-body unsubscribe-copy">
                <p>
                    Deleting this folder moves its feeds and subfolders to the
                    top level and deletes rules that apply only to this folder.
                    This cannot be undone.
                </p>
                {error ? <DialogError message={error} /> : null}
            </div>
            <div className="management-dialog-footer">
                <span />
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        data-dialog-initial-focus
                        disabled={busy}
                        onClick={onClose}
                    >
                        Keep folder
                    </button>
                    <button
                        className="danger-button"
                        type="submit"
                        disabled={busy}
                    >
                        {busy ? (
                            <LoaderCircle
                                className="spin"
                                aria-hidden="true"
                                size={15}
                            />
                        ) : (
                            <Trash2 aria-hidden="true" size={15} />
                        )}
                        Delete folder
                    </button>
                </div>
            </div>
        </form>
    );
}

function ContextManagementDialog({
    request,
    bootstrap,
    mutations,
    onClose,
    onRefresh,
    onMoveFeed,
    onUnsubscribe,
    showToast,
}: {
    request: ManagementRequest;
    bootstrap: BootstrapData;
    mutations: ReaderDataMutations;
    onClose: () => void;
    onRefresh: (feedId: number) => Promise<void>;
    onMoveFeed: (feed: Feed, folderId: number | null) => Promise<boolean>;
    onUnsubscribe: (feed: Feed) => Promise<boolean>;
    showToast: (message: string) => void;
}) {
    const returnFocusRef = useRef<HTMLElement | null>(
        document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null,
    );
    const closedRef = useRef(false);
    const feed =
        "feedId" in request
            ? bootstrap.feeds.find(
                  (candidate) => candidate.id === request.feedId,
              )
            : undefined;
    const folder =
        "folderId" in request
            ? bootstrap.folders.find(
                  (candidate) => candidate.id === request.folderId,
              )
            : "parentId" in request
              ? bootstrap.folders.find(
                    (candidate) => candidate.id === request.parentId,
                )
              : undefined;

    const finishClose = useCallback(() => {
        if (closedRef.current) {
            return;
        }
        closedRef.current = true;
        onClose();
        window.requestAnimationFrame(() => {
            const original = returnFocusRef.current;
            const feedSelector =
                "feedId" in request
                    ? `[data-management-feed-id="${request.feedId}"]`
                    : null;
            const folderId =
                "folderId" in request
                    ? request.folderId
                    : "parentId" in request
                      ? request.parentId
                      : null;
            const folderSelector =
                folderId === null
                    ? null
                    : `[data-management-folder-id="${folderId}"]`;
            if (original?.isConnected) {
                original.focus({ preventScroll: true });
                return;
            }
            const selectors = [
                feedSelector,
                folderSelector,
                ".menu-button",
                "[data-management-focus-fallback]",
            ];
            for (const selector of selectors) {
                if (!selector) {
                    continue;
                }
                for (const candidate of document.querySelectorAll<HTMLElement>(
                    selector,
                )) {
                    const bounds = candidate.getBoundingClientRect();
                    if (
                        candidate.isConnected &&
                        !candidate.closest("[inert]") &&
                        bounds.width > 0 &&
                        bounds.height > 0 &&
                        bounds.right > 0 &&
                        bounds.bottom > 0 &&
                        bounds.left < window.innerWidth &&
                        bounds.top < window.innerHeight &&
                        (!(candidate instanceof HTMLButtonElement) ||
                            !candidate.disabled)
                    ) {
                        candidate.focus({ preventScroll: true });
                        return;
                    }
                }
            }
        });
    }, [onClose, request]);

    const dialog = useDialog(finishClose, { openRequest: request });

    const close = dialog.close;
    const isRule =
        request.kind === "create-content-rule" ||
        request.kind === "create-feed-rule" ||
        request.kind === "create-folder-rule";
    const isWide = request.kind === "web-feed-selection";

    const targetRemoved =
        ("feedId" in request && !feed) ||
        (("folderId" in request || "parentId" in request) && !folder);
    useEffect(() => {
        if (targetRemoved) {
            finishClose();
        }
    }, [targetRemoved, finishClose]);

    if (targetRemoved) {
        return null;
    }

    const title =
        request.kind === "feed-settings"
            ? (feed?.title ?? "Feed settings")
            : request.kind === "web-feed-selection"
              ? "Edit page selection"
              : request.kind === "rename-feed"
                ? "Rename feed"
                : request.kind === "move-feed"
                  ? "Move to folder"
                  : request.kind === "unsubscribe-feed"
                    ? "Unsubscribe from this feed?"
                    : request.kind === "create-folder"
                      ? "Add folder"
                      : request.kind === "folder-settings"
                        ? "Folder settings"
                        : request.kind === "delete-folder"
                          ? "Delete this folder?"
                          : request.kind === "add-feed-to-folder"
                            ? "Move feed to folder"
                            : request.kind === "add-folder"
                              ? "Add subfolder"
                              : "Create rule";
    const detail =
        request.kind === "feed-settings"
            ? "Feed details and refresh status"
            : request.kind === "web-feed-selection"
              ? (feed?.title ?? "Web feed")
              : request.kind === "create-folder"
                ? "Organize subscriptions"
                : (feed?.title ?? folder?.name ?? "Feed management");
    const icon =
        request.kind === "create-folder" ||
        request.kind === "folder-settings" ||
        request.kind === "delete-folder" ||
        request.kind === "add-feed-to-folder" ||
        request.kind === "add-folder" ? (
            request.kind === "delete-folder" ? (
                <Trash2 size={16} />
            ) : (
                <Folder size={16} />
            )
        ) : request.kind === "unsubscribe-feed" ? (
            <Trash2 size={16} />
        ) : request.kind === "web-feed-selection" ? (
            <MousePointer2 size={16} />
        ) : (
            <Rss size={16} />
        );

    return (
        <Modal
            dialog={dialog}
            origin={request.origin}
            finalFocus={false}
            className={`management-dialog${isWide ? " is-wide" : ""}`}
            aria-labelledby={isRule ? undefined : "management-dialog-title"}
            aria-label={
                request.kind === "create-content-rule"
                    ? "Hide from article"
                    : isRule
                      ? "Create rule"
                      : undefined
            }
        >
            {isRule ? (
                <RuleForm
                    bootstrap={bootstrap}
                    preset={
                        request.kind === "create-content-rule"
                            ? {
                                  feedId: request.article.feedId,
                                  pattern: request.pattern,
                                  content: {
                                      article: request.article,
                                      full: request.full,
                                      sourceLine: request.sourceLine,
                                  },
                              }
                            : request.kind === "create-feed-rule"
                              ? { feedId: request.feedId }
                              : { folderId: request.folderId }
                    }
                    mutations={mutations}
                    onCancel={close}
                    onSaved={(rule) => {
                        showToast(`Added ${rule.name}`);
                        close();
                    }}
                    showToast={showToast}
                />
            ) : (
                <>
                    <DialogHeading
                        icon={icon}
                        title={title}
                        detail={detail}
                        onClose={close}
                    />
                    {request.kind === "feed-settings" && feed ? (
                        <FeedSettingsPanel
                            feed={feed}
                            mutations={mutations}
                            bootstrap={bootstrap}
                            onClose={close}
                            onRefresh={onRefresh}
                            showToast={showToast}
                        />
                    ) : request.kind === "web-feed-selection" && feed ? (
                        <WebFeedSelectionPanel
                            feed={feed}
                            mutations={mutations}
                            onClose={close}
                            showToast={showToast}
                        />
                    ) : request.kind === "rename-feed" && feed ? (
                        <RenameFeedForm
                            feed={feed}
                            mutations={mutations}
                            onClose={close}
                            showToast={showToast}
                        />
                    ) : request.kind === "move-feed" && feed ? (
                        <MoveFeedForm
                            feed={feed}
                            folders={bootstrap.folders}
                            onMoveFeed={onMoveFeed}
                            onClose={close}
                        />
                    ) : request.kind === "unsubscribe-feed" && feed ? (
                        <UnsubscribeForm
                            feed={feed}
                            onClose={close}
                            onUnsubscribe={onUnsubscribe}
                        />
                    ) : request.kind === "create-folder" ? (
                        <div className="management-dialog-body">
                            <FolderForm
                                bootstrap={bootstrap}
                                mutations={mutations}
                                onCancel={close}
                                onSaved={(savedFolder) => {
                                    showToast(`Created ${savedFolder.name}`);
                                    close();
                                }}
                                showToast={showToast}
                            />
                        </div>
                    ) : request.kind === "folder-settings" && folder ? (
                        <div className="management-dialog-body">
                            <FolderForm
                                bootstrap={bootstrap}
                                initial={folder}
                                mutations={mutations}
                                onCancel={close}
                                onSaved={(savedFolder) => {
                                    showToast(`Saved ${savedFolder.name}`);
                                    close();
                                }}
                                showToast={showToast}
                            />
                        </div>
                    ) : request.kind === "delete-folder" && folder ? (
                        <DeleteFolderForm
                            folder={folder}
                            mutations={mutations}
                            onClose={close}
                            showToast={showToast}
                        />
                    ) : request.kind === "add-feed-to-folder" && folder ? (
                        <AddFeedToFolderForm
                            folder={folder}
                            feeds={bootstrap.feeds}
                            onMoveFeed={onMoveFeed}
                            onClose={close}
                        />
                    ) : request.kind === "add-folder" && folder ? (
                        <div className="management-dialog-body">
                            <FolderForm
                                bootstrap={bootstrap}
                                defaultParentId={folder.id}
                                mutations={mutations}
                                onCancel={close}
                                onSaved={(savedFolder) => {
                                    showToast(`Created ${savedFolder.name}`);
                                    close();
                                }}
                                showToast={showToast}
                            />
                        </div>
                    ) : null}
                </>
            )}
        </Modal>
    );
}

export default ContextManagementDialog;
