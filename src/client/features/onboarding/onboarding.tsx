import { ArrowRight, Check, ChevronDown, Link2, Upload } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import type { SessionUser } from "../../../shared/auth.js";
import type { Feed } from "../../../shared/types.js";
import type { YouTubeConnectionResult } from "../../../shared/youtube-sync.js";
import { errorMessage } from "../../api/api-contract.js";
import { useDelayedPending } from "../../ui/loading.js";
import { ShortsChoice } from "../feeds/feed-choices.js";
import { OpmlInput } from "../feeds/opml-input.js";
import { AccountBrand } from "../landing/entry-motion";
import { AddedFeeds, SuggestedFeeds } from "./onboarding-feeds.js";
import { onboardingSources } from "./onboarding-sources.js";
import { onboardingSource, saveOnboardingSource } from "./onboarding-state.js";
import { SetupAddress, type SetupDraft } from "./setup-address.js";
import { useSetupLibrary } from "./use-setup-library.js";
import "./onboarding.css";

export default function Onboarding({
    user,
    youtubeResult,
    onFinish,
}: {
    user: SessionUser;
    youtubeResult: YouTubeConnectionResult | null;
    onFinish: () => void;
}) {
    const [source, setSource] = useState<AddFeedSourceType>(
        () => onboardingSource(user.id) ?? "rss",
    );
    const [drafts, setDrafts] = useState<
        Partial<Record<AddFeedSourceType, SetupDraft>>
    >({});
    const draft: SetupDraft = drafts[source] ?? { address: "", choices: {} };
    const { address, choices } = draft;
    const [expanded, setExpanded] = useState(false);
    const [connectionNotice, setConnectionNotice] = useState(() => {
        if (!youtubeResult) {
            return "";
        }
        return youtubeResult === "connected"
            ? "YouTube subscriptions synced."
            : youtubeResult === "cancelled"
              ? "YouTube connection cancelled."
              : "YouTube could not connect. Try again.";
    });
    const headingRef = useRef<HTMLHeadingElement>(null);
    const countRef = useRef<HTMLButtonElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const {
        feeds,
        folders,
        subscriptions,
        youtube,
        request,
        pending,
        pendingFeedKey,
        disabled,
        error,
        retry,
    } = useSetupLibrary(user.id, source);
    const busy = pending?.kind ?? null;
    const showProgress = useDelayedPending(request.isPending, busy);
    const notice = request.isIdle
        ? connectionNotice
        : (request.data?.message ?? "");
    const failed = request.data?.failed ?? [];
    const feedback =
        showProgress && busy === "address"
            ? "Looking for a feed…"
            : showProgress && busy === "import"
              ? "Importing subscriptions…"
              : notice;

    useLayoutEffect(() => {
        headingRef.current?.focus({ preventScroll: true });
    }, []);

    useEffect(() => {
        function handleEscape(event: KeyboardEvent) {
            if (event.key === "Escape" && !event.isComposing && !busy) {
                onFinish();
            }
        }
        document.addEventListener("keydown", handleEscape);
        return () => document.removeEventListener("keydown", handleEscape);
    }, [busy, onFinish]);

    function clearMessages() {
        request.reset();
        setConnectionNotice("");
    }

    function saveDraft(next: SetupDraft) {
        setDrafts((current) => ({ ...current, [source]: next }));
    }

    function addAddress() {
        request.mutate(
            { kind: "address", address, choices },
            {
                onSuccess(result) {
                    saveDraft({
                        address: "",
                        choices: result?.added ? {} : choices,
                    });
                },
            },
        );
    }

    function remove(feed: Feed, fromList = false) {
        request.mutate(
            { kind: "remove", feed },
            {
                onSuccess() {
                    if (feeds.length === 1) {
                        setExpanded(false);
                    }
                    if (fromList) {
                        const target =
                            feeds.length === 1 ? headingRef : countRef;
                        target.current?.focus();
                    }
                },
            },
        );
    }

    return (
        <div className="onboarding" data-saving={!!busy}>
            <div className="onboarding-content">
                <div className="account-topbar">
                    <AccountBrand />
                    <h1 id="auth-heading" ref={headingRef} tabIndex={-1}>
                        What would you like to <em>read?</em>
                    </h1>
                    <div aria-live="polite">
                        {feeds.length > 0 && (
                            <button
                                ref={countRef}
                                className="quiet-button onboarding-count"
                                type="button"
                                aria-expanded={expanded}
                                onClick={() => {
                                    setExpanded(!expanded);
                                }}
                            >
                                {feeds.length}{" "}
                                <span className="onboarding-count-label">
                                    {feeds.length === 1 ? "feed" : "feeds"}{" "}
                                    added
                                </span>
                                <ChevronDown size={16} aria-hidden="true" />
                            </button>
                        )}
                    </div>
                </div>
                {expanded && feeds.length > 0 && (
                    <AddedFeeds
                        feeds={feeds}
                        folders={folders}
                        disabled={disabled}
                        onRemove={(feed) => remove(feed, true)}
                    />
                )}
                <SetupAddress
                    source={source}
                    draft={draft}
                    busy={!!busy}
                    searching={showProgress && busy === "address"}
                    disabled={disabled}
                    onSelect={(value) => {
                        clearMessages();
                        saveOnboardingSource(user.id, value);
                        setSource(value);
                    }}
                    onChange={(next) => {
                        clearMessages();
                        saveDraft(next);
                    }}
                    onSubmit={addAddress}
                />
                {failed.length > 0 && (
                    <details className="onboarding-failures">
                        <summary>
                            {failed.length}{" "}
                            {failed.length === 1 ? "feed" : "feeds"} could not
                            be imported
                        </summary>
                        <ul>
                            {failed.map((failure) => (
                                <li key={failure.url}>
                                    <strong>
                                        {failure.title || failure.url}
                                    </strong>
                                    <p>{failure.error}</p>
                                </li>
                            ))}
                        </ul>
                    </details>
                )}
                <div className="onboarding-context">
                    <h2
                        id="suggestions-heading"
                        aria-live="polite"
                        className={error || feedback ? "sr-only" : undefined}
                    >
                        {onboardingSources[source].heading}
                    </h2>
                    {error && (
                        <div className="form-error" role="alert">
                            {typeof error === "string"
                                ? error
                                : errorMessage(error)}
                            {retry && (
                                <button
                                    className="quiet-button"
                                    type="button"
                                    onClick={retry}
                                >
                                    Retry
                                </button>
                            )}
                        </div>
                    )}
                    <div role="status" className="onboarding-feedback">
                        {feedback}
                    </div>
                    {source === "youtube" && (
                        <div className="onboarding-youtube">
                            {youtube?.available &&
                                (youtube.connected ? (
                                    <span
                                        className="onboarding-synced"
                                        title="YouTube channels synced"
                                    >
                                        <Check size={16} aria-hidden="true" />
                                        {youtube.feedCount}{" "}
                                        <span>channels synced</span>
                                    </span>
                                ) : (
                                    <button
                                        className="quiet-button"
                                        type="button"
                                        disabled={disabled}
                                        aria-label="Connect YouTube"
                                        title="Connect YouTube to sync subscriptions daily with read-only access"
                                        onClick={() =>
                                            request.mutate({
                                                kind: "youtube",
                                                filterShorts:
                                                    !choices.includeShorts,
                                            })
                                        }
                                    >
                                        <Link2 size={16} aria-hidden="true" />
                                        <span>
                                            Connect<span> YouTube</span>
                                        </span>
                                    </button>
                                ))}
                            <ShortsChoice
                                value={choices.includeShorts ?? false}
                                disabled={disabled}
                                onChange={(includeShorts) =>
                                    saveDraft({
                                        address,
                                        choices: { includeShorts },
                                    })
                                }
                            />
                        </div>
                    )}
                </div>
                <SuggestedFeeds
                    source={source}
                    subscriptions={subscriptions}
                    disabled={disabled}
                    pendingFeedKey={pendingFeedKey}
                    showProgress={showProgress}
                    onAdd={(item) =>
                        request.mutate(
                            { kind: "suggestion", item, choices },
                            {
                                onSuccess() {
                                    // Keep a typed address and its choices together.
                                    if (!address.trim()) {
                                        saveDraft({ address: "", choices: {} });
                                    }
                                },
                            },
                        )
                    }
                    onRemove={remove}
                />
            </div>
            <footer className="onboarding-footer">
                <OpmlInput
                    ref={fileRef}
                    onFile={(file) => {
                        setExpanded(false);
                        headingRef.current?.focus();
                        request.mutate({ kind: "import", file });
                    }}
                />
                <button
                    className="quiet-button onboarding-import"
                    type="button"
                    disabled={disabled}
                    onClick={() => fileRef.current?.click()}
                    title="Bring feeds and folders from another reader"
                >
                    <Upload size={16} aria-hidden="true" /> Import OPML
                </button>
                <button
                    className={
                        feeds.length
                            ? "primary-button"
                            : "quiet-button onboarding-skip"
                    }
                    type="button"
                    disabled={!!busy}
                    onClick={onFinish}
                >
                    <span className="onboarding-action">
                        <span aria-hidden={!feeds.length}>Start reading</span>
                        <span aria-hidden={!!feeds.length}>Skip for now</span>
                    </span>
                    <ArrowRight size={16} aria-hidden="true" />
                </button>
            </footer>
        </div>
    );
}
