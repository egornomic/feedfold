import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowRight,
    Check,
    ChevronDown,
    Link2,
    LoaderCircle,
    Minus,
    Plus,
    Rss,
    Upload,
    X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes.js";
import type {
    Feed,
    ImportResult,
    Rule,
    SessionUser,
} from "../../../shared/types.js";
import { api, errorMessage } from "../../api/api.js";
import { httpRequest } from "../../api/http-request.js";
import { readerKeys, youtubeQuery } from "../../api/query.js";
import { useDelayedPending } from "../../ui/loading.js";
import { FeedFavicon } from "../feeds/feed-favicon.js";
import { feedHost } from "../feeds/feed-format.js";
import { feedSourceUrl } from "../feeds/feed-source.js";
import { ADD_FEED_SOURCE_OPTIONS } from "../feeds/feed-source-options.js";
import { folderPathLabel } from "../feeds/folder-hierarchy.js";
import { AccountBrand } from "../landing/entry-motion";
import { useReaderData } from "../reader/reader-data.js";
import { onboardingSources } from "./onboarding-sources.js";
import {
    HIDE_SHORTS_RULE,
    onboardingFeedKey,
    onboardingSource,
    saveOnboardingSource,
} from "./onboarding-state.js";
import "./onboarding.css";

const isShortsRule = (rule: Rule) =>
    rule.action === "hide" &&
    rule.feedId === null &&
    rule.folderId === null &&
    rule.conditions.length === 1 &&
    rule.conditions[0]?.field === "media" &&
    rule.conditions[0].pattern === "youtube short";

function useDefaultShortsRule(userId: string, rules: Rule[] | undefined) {
    const client = useQueryClient();
    const defaultRule = useMutation({
        mutationKey: ["onboarding-default-rule", userId],
        mutationFn: () => api.createRule(HIDE_SHORTS_RULE),
        onSuccess: (rule) => {
            client.setQueryData(
                readerKeys.rules,
                (current: Rule[] | undefined) => [...(current ?? []), rule],
            );
        },
    });
    useEffect(() => {
        if (
            rules &&
            !rules.some(isShortsRule) &&
            defaultRule.isIdle &&
            client.isMutating({
                mutationKey: ["onboarding-default-rule", userId],
            }) === 0
        ) {
            defaultRule.mutate();
        }
    }, [rules, defaultRule.mutate, defaultRule.isIdle, client, userId]);
    return defaultRule;
}

function SuggestionButton({
    title,
    added,
    working,
    showProgress,
    disabled,
    onClick,
}: {
    title: string;
    added: boolean;
    working: boolean;
    showProgress: boolean;
    disabled: boolean;
    onClick: () => void;
}) {
    return (
        <button
            className="secondary-button onboarding-toggle"
            type="button"
            aria-label={`${added ? "Remove" : "Add"} ${title}`}
            aria-pressed={added}
            aria-busy={working}
            aria-disabled={working || undefined}
            disabled={disabled && !working}
            onClick={working ? undefined : onClick}
        >
            {showProgress ? (
                <LoaderCircle className="spin" size={16} aria-hidden="true" />
            ) : added ? (
                <>
                    <span className="onboarding-added">
                        <Check size={16} aria-hidden="true" /> Added
                    </span>
                    <span className="onboarding-remove">
                        <Minus size={16} aria-hidden="true" /> Remove
                    </span>
                </>
            ) : (
                <span>
                    <Plus size={16} aria-hidden="true" /> Add
                </span>
            )}
        </button>
    );
}

export default function Onboarding({
    user,
    youtubeResult,
    onFinish,
}: {
    user: SessionUser;
    youtubeResult: string | null;
    onFinish: () => void;
}) {
    const [source, setSource] = useState<AddFeedSourceType>(
        () => onboardingSource(user.id) ?? "rss",
    );
    const [addresses, setAddresses] = useState({
        rss: "",
        youtube: "",
        telegram: "",
        x: "",
    });
    const [expanded, setExpanded] = useState(false);
    const [notice, setNotice] = useState(() => {
        if (!youtubeResult) {
            return "";
        }
        return youtubeResult === "connected"
            ? "YouTube subscriptions synced."
            : youtubeResult === "cancelled"
              ? "YouTube connection cancelled."
              : "YouTube could not connect. Try again.";
    });
    const [failed, setFailed] = useState<ImportResult["failed"]>([]);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const countRef = useRef<HTMLButtonElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const address = addresses[source];
    const { addressLabel, heading } = onboardingSources[source];
    const SourceIcon =
        ADD_FEED_SOURCE_OPTIONS.find((option) => option.value === source)
            ?.icon ?? Rss;

    const { data: mutations, bootstrap, rules } = useReaderData();
    const feeds = bootstrap.data?.feeds ?? [];
    const folders = bootstrap.data?.folders ?? [];
    const subscriptions = useMemo(
        () =>
            new Map(
                feeds.map((feed) => [onboardingFeedKey(feed.feedUrl), feed]),
            ),
        [feeds],
    );
    const youtube = useQuery({
        ...youtubeQuery(user.id),
        enabled: source === "youtube",
    });
    const shortsRule = rules.data?.find(isShortsRule);
    const defaultRule = useDefaultShortsRule(user.id, rules.data);
    const request = useMutation({
        mutationFn: ({ run }: { key: string; run: () => Promise<unknown> }) =>
            run(),
    });
    const busy = request.isPending ? request.variables.key : null;
    const showProgress = useDelayedPending(request.isPending, busy);
    const updatingShorts = busy === "hide-shorts" || busy === "show-shorts";
    const hideShorts = updatingShorts
        ? busy === "hide-shorts"
        : shortsRule?.enabled;
    const disabled = !!busy || !bootstrap.data;
    const setupError =
        bootstrap.error ??
        rules.error ??
        defaultRule.error ??
        (source === "youtube" ? youtube.error : null);
    const error =
        request.error ??
        setupError ??
        (source === "youtube" ? youtube.data?.error : null);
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
        setNotice("");
        setFailed([]);
    }

    function perform(key: string, run: () => Promise<unknown>) {
        clearMessages();
        request.mutate({ key, run });
    }

    function toggleShorts() {
        if (!shortsRule || disabled) {
            return;
        }
        const enabled = !shortsRule.enabled;
        perform(enabled ? "hide-shorts" : "show-shorts", () =>
            mutations.updateRule(shortsRule.id, { enabled }),
        );
    }

    function add({
        title,
        feedUrl,
        siteUrl,
    }: Pick<Feed, "title" | "feedUrl" | "siteUrl">) {
        return mutations.createFeed({
            sourceKind: "published",
            title,
            feedUrl,
            siteUrl,
        });
    }

    async function addAddress() {
        const url = feedSourceUrl(source, address);
        const result = await api.discoverFeed(url);
        if (result.kind !== "published") {
            throw new Error(
                "No published feed found. Try a direct feed URL. You can set up a web feed later in the reader.",
            );
        }
        const existing = subscriptions.get(
            onboardingFeedKey(result.preview.feedUrl),
        );
        if (existing) {
            setNotice(`${existing.title} is already in your feeds.`);
        } else {
            const feed = await add(result.preview);
            setNotice(`${feed.title} added.`);
        }
        setAddresses({ ...addresses, [source]: "" });
    }

    function remove(feed: Feed, fromList = false) {
        perform(onboardingFeedKey(feed.feedUrl), async () => {
            await mutations.deleteFeed(feed.id);
            if (feeds.length === 1) {
                setExpanded(false);
            }
            if (fromList) {
                const target = feeds.length === 1 ? headingRef : countRef;
                target.current?.focus();
            }
        });
    }

    async function importFile(file: File) {
        setExpanded(false);
        headingRef.current?.focus();
        const result = await mutations.importOpml(file);
        setFailed(result.failed);
        setNotice(
            `${result.imported} imported · ${result.duplicates} already added`,
        );
    }

    async function connect() {
        const { url } = await httpRequest<{ url: string }>(
            "/api/youtube/connect",
            {
                method: "POST",
                headers: { "X-Feedfold-Account": user.id },
            },
        );
        window.location.assign(url);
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
                    <ul className="onboarding-chosen" aria-label="Added feeds">
                        {feeds.map((feed) => {
                            const host = feedHost(feed.siteUrl ?? feed.feedUrl);
                            return (
                                <li key={feed.id}>
                                    <span>
                                        {feed.folderId !== null && (
                                            <small>
                                                {folderPathLabel(
                                                    feed.folderId,
                                                    folders,
                                                )}{" "}
                                                /{" "}
                                            </small>
                                        )}
                                        {feed.title} <small>{host}</small>
                                    </span>
                                    <button
                                        className="icon-button"
                                        disabled={disabled}
                                        type="button"
                                        aria-label={`Remove ${feed.title} from ${host}`}
                                        onClick={() => remove(feed, true)}
                                    >
                                        <X size={16} aria-hidden="true" />
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                )}
                <form
                    className="onboarding-address"
                    onSubmit={(event) => {
                        event.preventDefault();
                        perform("address", addAddress);
                    }}
                >
                    <label className="form-field">
                        <SourceIcon size={18} aria-hidden="true" />
                        <input
                            ref={inputRef}
                            name="feed-address"
                            type="text"
                            inputMode={source === "rss" ? "url" : "text"}
                            enterKeyHint="go"
                            autoCapitalize="none"
                            autoCorrect="off"
                            autoComplete="off"
                            spellCheck={false}
                            aria-label={addressLabel}
                            placeholder={
                                source === "rss"
                                    ? addressLabel
                                    : "@handle or URL"
                            }
                            value={address}
                            readOnly={!!busy}
                            onChange={(event) => {
                                clearMessages();
                                setAddresses({
                                    ...addresses,
                                    [source]: event.target.value,
                                });
                            }}
                        />
                    </label>
                    <button
                        className="primary-button"
                        type="submit"
                        disabled={disabled || !address.trim()}
                    >
                        {showProgress && busy === "address" ? (
                            <LoaderCircle
                                className="spin"
                                size={16}
                                aria-hidden="true"
                            />
                        ) : (
                            <Plus size={16} aria-hidden="true" />
                        )}
                        Add
                    </button>
                </form>
                <div className="onboarding-sources">
                    {ADD_FEED_SOURCE_OPTIONS.map(
                        ({ value, label, icon: Icon }) => (
                            <button
                                type="button"
                                key={value}
                                aria-label={label}
                                aria-pressed={value === source}
                                className="quiet-button"
                                disabled={!!busy}
                                onMouseDown={(event) => {
                                    if (
                                        document.activeElement ===
                                        inputRef.current
                                    ) {
                                        event.preventDefault();
                                    }
                                }}
                                onClick={(event) => {
                                    clearMessages();
                                    saveOnboardingSource(user.id, value);
                                    setSource(value);
                                    if (
                                        event.detail === 0 ||
                                        window.matchMedia("(pointer: fine)")
                                            .matches
                                    ) {
                                        inputRef.current?.focus({
                                            preventScroll: true,
                                        });
                                    }
                                }}
                            >
                                <Icon size={16} aria-hidden="true" />
                                <span>{onboardingSources[value].label}</span>
                            </button>
                        ),
                    )}
                </div>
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
                        {heading}
                    </h2>
                    {error && (
                        <div className="form-error" role="alert">
                            {typeof error === "string"
                                ? error
                                : errorMessage(error)}
                            {error === setupError && (
                                <button
                                    className="quiet-button"
                                    type="button"
                                    onClick={() => {
                                        if (bootstrap.error) {
                                            void bootstrap.refetch();
                                        }
                                        if (rules.error) {
                                            void rules.refetch();
                                        }
                                        if (youtube.error) {
                                            void youtube.refetch();
                                        }
                                        if (defaultRule.isError) {
                                            defaultRule.reset();
                                        }
                                    }}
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
                            {youtube.data?.available &&
                                (youtube.data.connected ? (
                                    <span
                                        className="onboarding-synced"
                                        title="YouTube channels synced"
                                    >
                                        <Check size={16} aria-hidden="true" />
                                        {youtube.data.feedCount}{" "}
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
                                            perform("youtube", connect)
                                        }
                                    >
                                        <Link2 size={16} aria-hidden="true" />
                                        <span>
                                            Connect<span> YouTube</span>
                                        </span>
                                    </button>
                                ))}
                            <label
                                className="onboarding-shorts"
                                htmlFor="onboarding-hide-shorts"
                            >
                                Hide Shorts
                                <button
                                    id="onboarding-hide-shorts"
                                    className={`switch ${hideShorts ? "is-on" : ""}`}
                                    type="button"
                                    role="switch"
                                    aria-label="Hide Shorts"
                                    aria-checked={hideShorts ?? false}
                                    aria-busy={updatingShorts || !shortsRule}
                                    aria-disabled={disabled || undefined}
                                    disabled={!shortsRule}
                                    onClick={toggleShorts}
                                >
                                    {shortsRule && <span />}
                                </button>
                            </label>
                        </div>
                    )}
                </div>
                {/* Keep loaded icons mounted when revisiting a source. */}
                <div className="onboarding-suggestions">
                    {ADD_FEED_SOURCE_OPTIONS.map(({ value }) => (
                        <ul
                            key={value}
                            hidden={value !== source}
                            aria-labelledby="suggestions-heading"
                        >
                            {onboardingSources[value].suggestions.map(
                                (item) => {
                                    const key = onboardingFeedKey(item.feedUrl);
                                    const feed = subscriptions.get(key);
                                    return (
                                        <li key={item.feedUrl}>
                                            <FeedFavicon
                                                title={item.title}
                                                iconUrl={item.iconUrl}
                                            />
                                            <div>
                                                <strong>{item.title}</strong>
                                                {item.topic}
                                            </div>
                                            <SuggestionButton
                                                title={item.title}
                                                added={!!feed}
                                                working={busy === key}
                                                showProgress={
                                                    showProgress && busy === key
                                                }
                                                disabled={disabled}
                                                onClick={() => {
                                                    if (feed) {
                                                        remove(feed);
                                                    } else {
                                                        perform(key, () =>
                                                            add(item),
                                                        );
                                                    }
                                                }}
                                            />
                                        </li>
                                    );
                                },
                            )}
                        </ul>
                    ))}
                </div>
            </div>
            <footer className="onboarding-footer">
                <input
                    ref={fileRef}
                    name="subscriptions"
                    hidden
                    type="file"
                    accept=".opml,.xml,text/xml,application/xml"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) {
                            perform("import", () => importFile(file));
                        }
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
