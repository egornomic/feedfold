import { useMutation } from "@tanstack/react-query";
import {
    AlertTriangle,
    ChevronRight,
    Globe2,
    LoaderCircle,
    Search,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import type { WebPageFeedDiscovery } from "../../../shared/feed-preview";
import { xTimeline } from "../../../shared/x";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import {
    AddFeedReview,
    type FeedReview,
    type SubscriptionProps,
} from "./add-feed-review";
import { FeedPreviewSkeleton } from "./feed-entries-preview";
import { feedSourceUrl } from "./feed-source";
import { ADD_FEED_SOURCE_OPTIONS, feedSources } from "./feed-source-options";
import "./add-feed-form.css";

type Discovery =
    | { kind: "discover"; sourceType: AddFeedSourceType; address: string }
    | { kind: "analyze"; url: string };

async function findFeed(
    request: Discovery,
): Promise<FeedReview | WebPageFeedDiscovery> {
    if (request.kind === "analyze") {
        return { kind: "web", analysis: await api.analyzeWebPage(request.url) };
    }
    return api.discoverFeed(feedSourceUrl(request.sourceType, request.address));
}

export function AddFeedForm({
    initialSourceUrl,
    initialSourceType,
    ...subscription
}: SubscriptionProps & {
    initialSourceUrl: string;
    initialSourceType?: AddFeedSourceType | undefined;
}) {
    const [sourceType, setSourceType] = useState<AddFeedSourceType | null>(
        initialSourceType ?? (initialSourceUrl ? "rss" : null),
    );
    const [addresses, setAddresses] = useState<
        Partial<Record<AddFeedSourceType, string>>
    >({ rss: initialSourceUrl });
    const [folderId, setFolderId] = useState<number | null>(null);
    const headingRef = useRef<HTMLHeadingElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const flowRef = useRef<HTMLElement>(null);
    function updateAddress(source: AddFeedSourceType, value: string) {
        setAddresses((current) => ({ ...current, [source]: value }));
    }
    const search = useMutation({
        mutationFn: findFeed,
        onSuccess(result, request) {
            if (request.kind === "discover" && result.kind === "published") {
                const profile = xTimeline(result.preview.feedUrl)?.profileUrl;
                if (profile) {
                    updateAddress(request.sourceType, profile);
                }
            }
        },
    });
    const { mutate: find, data: result, error } = search;
    const autoDiscoveryStarted = useRef(false);
    useEffect(() => {
        if (initialSourceUrl && !autoDiscoveryStarted.current) {
            autoDiscoveryStarted.current = true;
            find({
                kind: "discover",
                sourceType: "rss",
                address: initialSourceUrl,
            });
        }
    }, [find, initialSourceUrl]);
    const step = search.isPending
        ? search.variables.kind
        : (result?.kind ?? (sourceType ? "address" : "source"));
    useLayoutEffect(() => {
        const page = flowRef.current?.closest<HTMLElement>(".management-page");
        if (page) {
            page.scrollTop = 0;
        }
        if (step === "address") {
            inputRef.current?.focus();
        } else {
            headingRef.current?.focus();
        }
    }, [step]);

    function content() {
        if (!sourceType) {
            return (
                <div className="add-feed-stage">
                    <header className="add-feed-stage-heading">
                        <span className="add-feed-step">
                            Step 1 of 3 · Choose a source
                        </span>
                        <h2 ref={headingRef} tabIndex={-1}>
                            What do you want to follow?
                        </h2>
                        <p>Preview recent posts before you subscribe.</p>
                    </header>
                    <div className="add-feed-source-list">
                        {ADD_FEED_SOURCE_OPTIONS.map((option) => {
                            const OptionIcon = option.icon;
                            return (
                                <button
                                    className="add-feed-source-row"
                                    key={option.value}
                                    type="button"
                                    onClick={() => setSourceType(option.value)}
                                >
                                    <span
                                        className="add-feed-source-mark"
                                        aria-hidden="true"
                                    >
                                        <OptionIcon size={19} />
                                    </span>
                                    <span className="add-feed-source-copy">
                                        <span>
                                            <strong>{option.label}</strong>
                                            {option.recommended ? (
                                                <span className="add-feed-recommended">
                                                    Recommended
                                                </span>
                                            ) : null}
                                        </span>
                                        <small>{option.detail}</small>
                                    </span>
                                    <ChevronRight
                                        aria-hidden="true"
                                        size={18}
                                    />
                                </button>
                            );
                        })}
                    </div>
                </div>
            );
        }
        const source = feedSources[sourceType];
        if (search.isPending) {
            const analyzing = search.variables.kind === "analyze";
            return (
                <div
                    className="add-feed-stage add-feed-loading-stage"
                    role="status"
                >
                    <LoaderCircle
                        className="spin"
                        aria-hidden="true"
                        size={24}
                    />
                    <span className="add-feed-step">
                        Step 2 of 3 · Find the source
                    </span>
                    <h2 ref={headingRef} tabIndex={-1}>
                        {analyzing
                            ? "Finding repeatable entries"
                            : source.loading}
                    </h2>
                    <p>
                        {analyzing
                            ? "Feedfold is loading the page and looking for " +
                              "groups of links that repeat."
                            : source.loadingDescription}
                    </p>
                    <FeedPreviewSkeleton web={analyzing} />
                </div>
            );
        }
        if (result?.kind === "web_page") {
            return (
                <div className="add-feed-stage">
                    <header className="add-feed-stage-heading">
                        <span className="add-feed-step">
                            Step 2 of 3 · Find the source
                        </span>
                        <h2 ref={headingRef} tabIndex={-1}>
                            No RSS feed found
                        </h2>
                    </header>
                    <div className="add-feed-fallback">
                        <span
                            className="add-feed-source-mark"
                            aria-hidden="true"
                        >
                            <Globe2 size={20} />
                        </span>
                        <div>
                            <strong>Use a web feed instead</strong>
                            <p>
                                RSS delivers updates published by the site. A
                                web feed checks this page for new links in a
                                list you choose.
                            </p>
                        </div>
                        <div className="add-feed-fallback-actions">
                            <button
                                className="secondary-button"
                                type="button"
                                onClick={search.reset}
                            >
                                Try another address
                            </button>
                            <button
                                className="primary-button"
                                type="button"
                                onClick={() =>
                                    find({
                                        kind: "analyze",
                                        url: result.pageUrl,
                                    })
                                }
                            >
                                <Globe2 aria-hidden="true" size={16} />
                                Set up web feed
                            </button>
                        </div>
                    </div>
                </div>
            );
        }
        if (result) {
            return (
                <AddFeedReview
                    review={result}
                    sourceType={sourceType}
                    {...subscription}
                    folderId={folderId}
                    onFolderChange={setFolderId}
                    onBack={search.reset}
                />
            );
        }
        const SelectedSourceIcon = source.icon;
        const sourceInput = addresses[sourceType] ?? "";
        return (
            <div className="add-feed-stage">
                <header className="add-feed-stage-heading">
                    <span className="add-feed-step">
                        Step 2 of 3 · Enter the source
                    </span>
                    <h2>{source.heading}</h2>
                    <p>{source.description}</p>
                </header>

                <div className="add-feed-selected-source">
                    <span className="add-feed-source-mark" aria-hidden="true">
                        <SelectedSourceIcon size={18} />
                    </span>
                    <span>
                        <strong>{source.label}</strong>
                        <small>{source.detail}</small>
                    </span>
                    <button
                        className="quiet-button"
                        type="button"
                        onClick={() => {
                            setSourceType(null);
                            search.reset();
                        }}
                    >
                        Change
                    </button>
                </div>

                <form
                    className="add-feed-address-form"
                    onSubmit={(event) => {
                        event.preventDefault();
                        find({
                            kind: "discover",
                            sourceType,
                            address: sourceInput,
                        });
                    }}
                >
                    <label className="field">
                        <span id="feed-url-label">{source.addressLabel}</span>
                        <span className="feed-source-input">
                            <input
                                ref={inputRef}
                                type="text"
                                inputMode={
                                    sourceType === "rss" ? "url" : "text"
                                }
                                required
                                value={sourceInput}
                                title={source.help}
                                placeholder={source.placeholder}
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                aria-labelledby="feed-url-label"
                                aria-invalid={error ? true : undefined}
                                aria-describedby={
                                    error
                                        ? "feed-url-help feed-discovery-error"
                                        : "feed-url-help"
                                }
                                onChange={(event) => {
                                    updateAddress(
                                        sourceType,
                                        event.target.value,
                                    );
                                    if (error) {
                                        search.reset();
                                    }
                                }}
                            />
                        </span>
                        <small id="feed-url-help">{source.help}</small>
                    </label>

                    {error && (
                        <div
                            id="feed-discovery-error"
                            className="feed-discovery-error with-inline-icon"
                            role="alert"
                        >
                            <AlertTriangle aria-hidden="true" size={17} />
                            <span>{errorMessage(error)}</span>
                        </div>
                    )}

                    <button
                        className="primary-button"
                        type="submit"
                        disabled={!sourceInput.trim()}
                    >
                        <Search aria-hidden="true" size={16} />
                        {source.action}
                    </button>
                </form>
                {sourceType === "youtube" && subscription.youtubeSuggestion}
            </div>
        );
    }
    return (
        <section
            ref={flowRef}
            className="add-feed-flow"
            aria-busy={search.isPending}
        >
            {content()}
        </section>
    );
}
