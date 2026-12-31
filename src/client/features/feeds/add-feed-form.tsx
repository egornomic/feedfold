import {
    AlertTriangle,
    ArrowLeft,
    Check,
    CheckCircle2,
    ChevronRight,
    Globe2,
    LoaderCircle,
    Plus,
    Rss,
    Search,
} from "lucide-react";
import {
    type FormEvent,
    type ReactNode,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { FeedInput } from "../../../shared/api/inputs";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import {
    INITIAL_ARTICLE_LIMIT,
    selectedPreview,
} from "../../../shared/feed-preview";
import type {
    Feed,
    FeedPreview,
    Folder,
    WebFeedAnalysis,
    WebPageFeedDiscovery,
} from "../../../shared/types";
import { DEFAULT_X_POSTS, xTimeline } from "../../../shared/x";
import { api, errorMessage } from "../../api/api";
import { useRequestMutation } from "../../api/use-request-mutation";
import { DropdownSelect } from "../../ui/dropdown";
import type { ReaderDataMutations } from "../reader/reader-data";
import { ShortsChoice, XPostChoices } from "./feed-choices";
import {
    FeedEntriesPreview,
    FeedLink,
    FeedPreviewSkeleton,
} from "./feed-entries-preview";
import { feedHost } from "./feed-format";
import { feedSourceKey, feedSourceUrl } from "./feed-source";
import { ADD_FEED_SOURCE_OPTIONS } from "./feed-source-options";
import { folderPathLabel } from "./folder-hierarchy";
import { WebFeedSetup } from "./web-feed-setup";
import "./add-feed-form.css";

const ADD_FEED_INPUTS = {
    rss: {
        label: "Website or feed address",
        heading: "Which website or feed do you want to follow?",
        placeholder: "gwern.net/blog",
        help: "Enter a website or feed address. No need to include https://.",
        action: "Find feed",
        loading: "Finding the published feed",
        loadingDescription:
            "Checking the website for a published feed and loading its latest entries.",
        add: "Add feed",
    },
    youtube: {
        label: "YouTube channel handle or URL",
        heading: "Which YouTube channel?",
        placeholder: "@kurzgesagt",
        help: "Paste a channel URL or enter the handle with or without @.",
        action: "Preview channel",
        loading: "Loading channel",
        loadingDescription: "Loading the channel's feed and its latest videos.",
        add: "Add YouTube feed",
    },
    telegram: {
        label: "Telegram channel handle or URL",
        heading: "Which public Telegram channel?",
        placeholder: "durov",
        help: "Paste a public channel URL or enter the handle with or without @.",
        action: "Preview channel",
        loading: "Loading channel",
        loadingDescription: "Loading the public channel and its latest posts.",
        add: "Add Telegram feed",
    },
    x: {
        label: "X profile handle or URL",
        heading: "Which X profile?",
        placeholder: "egornomic",
        help: "Paste a profile URL or enter the handle with or without @.",
        action: "Preview profile",
        loading: "Loading profile",
        loadingDescription: "Checking for recent posts.",
        add: "Add X feed",
    },
};

type AddFeedStage =
    | { kind: "source" }
    | {
          kind: "address" | "finding" | "analyzing";
          sourceType: AddFeedSourceType;
      }
    | {
          kind: "published-review";
          sourceType: AddFeedSourceType;
          preview: FeedPreview;
      }
    | {
          kind: "web-offer";
          sourceType: AddFeedSourceType;
          webPage: WebPageFeedDiscovery;
      }
    | {
          kind: "web-review";
          sourceType: AddFeedSourceType;
          analysis: WebFeedAnalysis;
          selectedCandidateId: string | null;
      };

function FeedConfirmationBar({
    addLabel,
    title,
    folderId,
    folders,
    saving,
    existingFeed,
    onCancel,
    onTitleChange,
    onFolderChange,
}: {
    addLabel: string;
    title: string;
    folderId: number | null;
    folders: Folder[];
    saving: boolean;
    existingFeed: Feed | undefined;
    onCancel: () => void;
    onTitleChange: (title: string) => void;
    onFolderChange: (folderId: number | null) => void;
}) {
    const disabled = saving || !!existingFeed;
    const statusTitle = existingFeed ? "Already in your feeds" : "Finish setup";
    const statusDescription = existingFeed
        ? `You already follow this source as ${existingFeed.title}.`
        : "Give the feed a name and choose where it belongs.";
    return (
        <section
            className="feed-confirmation-bar"
            aria-label="Confirm subscription"
            data-blocked={!!existingFeed || undefined}
        >
            <div className="feed-confirmation-status" aria-live="polite">
                {existingFeed ? (
                    <CheckCircle2 aria-hidden="true" size={18} />
                ) : (
                    <Check aria-hidden="true" size={18} />
                )}
                <span>
                    <strong>{statusTitle}</strong>
                    <small>{statusDescription}</small>
                </span>
            </div>

            <div className="feed-confirmation-settings">
                <label className="field">
                    <span>Name</span>
                    <input
                        value={title}
                        disabled={disabled}
                        onChange={(event) => onTitleChange(event.target.value)}
                    />
                </label>
                <div className="field">
                    <span>Folder</span>
                    <DropdownSelect
                        ariaLabel="Folder"
                        value={folderId === null ? "" : String(folderId)}
                        disabled={disabled}
                        options={[
                            { value: "", label: "No folder" },
                            ...folders.map((folder) => ({
                                value: String(folder.id),
                                label: folderPathLabel(folder.id, folders),
                            })),
                        ]}
                        onChange={(value) =>
                            onFolderChange(value ? Number(value) : null)
                        }
                    />
                </div>
            </div>
            <div className="feed-confirmation-actions">
                <button
                    className="secondary-button"
                    type="button"
                    onClick={onCancel}
                    disabled={saving}
                >
                    Back to feeds
                </button>
                <button
                    className="primary-button"
                    type="submit"
                    disabled={disabled}
                >
                    {saving ? (
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={16}
                        />
                    ) : existingFeed ? (
                        <Check aria-hidden="true" size={16} />
                    ) : (
                        <Plus aria-hidden="true" size={16} />
                    )}
                    {existingFeed ? "Already added" : addLabel}
                </button>
            </div>
        </section>
    );
}

export function AddFeedForm({
    feeds,
    folders,
    initialSourceUrl,
    initialSourceType,
    mutations,
    youtubeSuggestion,
    onCancel,
    onSaved,
}: {
    feeds: Feed[];
    folders: Folder[];
    initialSourceUrl: string;
    initialSourceType?: AddFeedSourceType | undefined;
    mutations: ReaderDataMutations;
    youtubeSuggestion: ReactNode;
    onCancel: () => void;
    onSaved: (feed: Feed) => void;
}) {
    const { run: mutateRequest } = useRequestMutation();
    const [stage, setStage] = useState<AddFeedStage>(() => {
        const sourceType =
            initialSourceType ?? (initialSourceUrl ? "rss" : null);
        return sourceType
            ? { kind: "address", sourceType }
            : { kind: "source" };
    });
    const [sourceInputs, setSourceInputs] = useState<
        Record<AddFeedSourceType, string>
    >({
        rss: initialSourceUrl,
        youtube: "",
        telegram: "",
        x: "",
    });
    const [title, setTitle] = useState("");
    const [xPosts, setXPosts] = useState(DEFAULT_X_POSTS);
    const [includeShorts, setIncludeShorts] = useState(false);
    const [folderId, setFolderId] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const previewHeadingRef = useRef<HTMLHeadingElement>(null);
    const sourceHeadingRef = useRef<HTMLHeadingElement>(null);
    const addressInputRef = useRef<HTMLInputElement>(null);
    const flowRef = useRef<HTMLElement>(null);
    const autoDiscoveryStarted = useRef(false);
    const published = stage.kind === "published-review" ? stage.preview : null;
    const sourceType = published?.shorts
        ? "youtube"
        : stage.kind === "source"
          ? null
          : stage.sourceType;
    const sourceInput = sourceType ? sourceInputs[sourceType] : "";
    const inputConfig = sourceType ? ADD_FEED_INPUTS[sourceType] : null;
    const sourceOption = sourceType
        ? ADD_FEED_SOURCE_OPTIONS.find((option) => option.value === sourceType)
        : null;
    const SelectedSourceIcon = sourceOption?.icon ?? Rss;
    const web = stage.kind === "web-review" ? stage : null;
    const selectedCandidate = web?.analysis.candidates.find(
        (candidate) => candidate.id === web.selectedCandidateId,
    );
    const currentSourceUrl = published?.feedUrl ?? web?.analysis.pageUrl;
    const existingFeed = useMemo(() => {
        if (!currentSourceUrl || saving) {
            return undefined;
        }
        const key = feedSourceKey(currentSourceUrl);
        return feeds.find((feed) => feedSourceKey(feed.feedUrl) === key);
    }, [feeds, currentSourceUrl, saving]);
    const entries =
        published &&
        selectedPreview(published, existingFeed ?? { xPosts, includeShorts });
    const loading = stage.kind === "finding" || stage.kind === "analyzing";

    useLayoutEffect(() => {
        const scrollContainer =
            flowRef.current?.closest<HTMLElement>(".management-page");
        if (scrollContainer) {
            scrollContainer.scrollTop = 0;
        }
        if (stage.kind === "source") {
            sourceHeadingRef.current?.focus();
        } else if (stage.kind === "address") {
            addressInputRef.current?.focus();
        } else {
            previewHeadingRef.current?.focus();
        }
    }, [stage.kind]);

    const editAddress = (addressSourceType: AddFeedSourceType) => {
        setStage({ kind: "address", sourceType: addressSourceType });
        setError(null);
    };

    const discover = useCallback(
        async (url: string, requestedSourceType: AddFeedSourceType) => {
            setStage({ kind: "finding", sourceType: requestedSourceType });
            setError(null);
            try {
                const result = await mutateRequest(() => api.discoverFeed(url));
                if (result.kind === "published") {
                    const profile = xTimeline(
                        result.preview.feedUrl,
                    )?.profileUrl;
                    if (profile) {
                        setSourceInputs((current) => ({
                            ...current,
                            [requestedSourceType]: profile,
                        }));
                    }
                    setStage({
                        kind: "published-review",
                        sourceType: requestedSourceType,
                        preview: result.preview,
                    });
                    setTitle(result.preview.title);
                    setXPosts(DEFAULT_X_POSTS);
                    setIncludeShorts(false);
                } else {
                    setStage({
                        kind: "web-offer",
                        sourceType: requestedSourceType,
                        webPage: result,
                    });
                    setTitle(result.title);
                }
            } catch (error) {
                setStage({ kind: "address", sourceType: requestedSourceType });
                setError(errorMessage(error));
            }
        },
        [mutateRequest],
    );

    useEffect(() => {
        if (!initialSourceUrl || autoDiscoveryStarted.current) {
            return;
        }
        autoDiscoveryStarted.current = true;
        void discover(feedSourceUrl("rss", initialSourceUrl), "rss");
    }, [discover, initialSourceUrl]);

    const analyzeWebPage = async (
        pageSourceType: AddFeedSourceType,
        url: string,
    ) => {
        setStage({ kind: "analyzing", sourceType: pageSourceType });
        setError(null);
        try {
            const result = await mutateRequest(() => api.analyzeWebPage(url));
            setStage({
                kind: "web-review",
                sourceType: pageSourceType,
                analysis: result,
                selectedCandidateId: result.selectedCandidateId,
            });
            setTitle(result.title);
        } catch (caught) {
            setStage({ kind: "address", sourceType: pageSourceType });
            setError(errorMessage(caught));
        }
    };

    const save = async (event: FormEvent) => {
        event.preventDefault();
        if (existingFeed) {
            return;
        }

        let input: FeedInput;
        if (published) {
            input = {
                sourceKind: "published",
                title: title.trim() || published.title,
                feedUrl: published.feedUrl,
                siteUrl: published.siteUrl,
                folderId,
                ...(published.xExtras && { xPosts }),
                ...(published.shorts && { includeShorts }),
            };
        } else if (web && selectedCandidate) {
            const { config } = selectedCandidate;
            input = {
                sourceKind: "web",
                title: title.trim() || web.analysis.title || config.pageUrl,
                feedUrl: config.pageUrl,
                siteUrl: config.pageUrl,
                folderId,
                webConfig: config,
            };
        } else {
            return;
        }

        setSaving(true);
        setError(null);
        try {
            onSaved(await mutations.createFeed(input));
        } catch (error) {
            setError(`Could not add this feed. ${errorMessage(error)}`);
            setSaving(false);
        }
    };

    const errorAlert = error && (
        <div
            id="feed-discovery-error"
            className="feed-discovery-error"
            role="alert"
        >
            <AlertTriangle aria-hidden="true" size={17} />
            <span>{error}</span>
        </div>
    );
    const confirmation = (
        <FeedConfirmationBar
            addLabel={
                published && inputConfig ? inputConfig.add : "Add web feed"
            }
            title={title}
            folderId={folderId}
            folders={folders}
            saving={saving}
            existingFeed={existingFeed}
            onCancel={onCancel}
            onTitleChange={setTitle}
            onFolderChange={setFolderId}
        />
    );

    return (
        <section
            ref={flowRef}
            className="add-feed-flow"
            aria-busy={loading || saving}
        >
            {stage.kind === "source" ? (
                <div className="add-feed-stage">
                    <header className="add-feed-stage-heading">
                        <span className="add-feed-step">
                            Step 1 of 3 · Choose a source
                        </span>
                        <h2 ref={sourceHeadingRef} tabIndex={-1}>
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
                                    onClick={() => editAddress(option.value)}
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
            ) : loading ? (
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
                    <h2>
                        {stage.kind === "analyzing"
                            ? "Finding repeatable entries"
                            : inputConfig?.loading}
                    </h2>
                    <p>
                        {stage.kind === "analyzing"
                            ? "Feedfold is loading the page and looking for " +
                              "groups of links that repeat."
                            : inputConfig?.loadingDescription}
                    </p>
                    <FeedPreviewSkeleton web={stage.kind === "analyzing"} />
                </div>
            ) : published && entries ? (
                <form
                    className="add-feed-stage"
                    onSubmit={(event) => void save(event)}
                >
                    <header className="add-feed-stage-heading add-feed-review-heading">
                        <div>
                            <span className="add-feed-step">
                                Step 3 of 3 · Review and add
                            </span>
                            <h2 ref={previewHeadingRef} tabIndex={-1}>
                                {published.shorts
                                    ? "Review channel"
                                    : "This feed is ready"}
                            </h2>
                            <p>
                                {published.shorts
                                    ? `Your feed starts with up to ${INITIAL_ARTICLE_LIMIT} recent videos.`
                                    : published.xExtras
                                      ? `Start with up to ${INITIAL_ARTICLE_LIMIT} matching posts, plus earlier posts in those threads.`
                                      : "Check the recent entries, then choose its name and folder."}
                            </p>
                        </div>
                        <button
                            className="quiet-button"
                            type="button"
                            onClick={() => editAddress(stage.sourceType)}
                        >
                            <ArrowLeft aria-hidden="true" size={15} />
                            Edit address
                        </button>
                    </header>

                    {errorAlert}

                    <section aria-labelledby="feed-preview-heading">
                        <div className="feed-preview-header">
                            <div
                                className="add-feed-source-mark"
                                aria-hidden="true"
                            >
                                <SelectedSourceIcon size={20} />
                            </div>
                            <div className="feed-preview-title-copy">
                                <h3 id="feed-preview-heading">
                                    {published.title}
                                </h3>
                                <div className="feed-preview-links">
                                    {published.siteUrl ? (
                                        <FeedLink href={published.siteUrl}>
                                            {feedHost(published.siteUrl)}
                                        </FeedLink>
                                    ) : (
                                        <span>
                                            {feedHost(published.feedUrl)}
                                        </span>
                                    )}
                                    {!published.xExtras && (
                                        <>
                                            <span aria-hidden="true">·</span>
                                            <FeedLink href={published.feedUrl}>
                                                Open feed source
                                            </FeedLink>
                                        </>
                                    )}
                                </div>
                            </div>
                            {published.shorts && !existingFeed && (
                                <ShortsChoice
                                    value={includeShorts}
                                    disabled={saving}
                                    onChange={setIncludeShorts}
                                />
                            )}
                        </div>

                        {published.xExtras && !existingFeed && (
                            <XPostChoices
                                value={xPosts}
                                disabled={saving}
                                onChange={setXPosts}
                            />
                        )}
                        <FeedEntriesPreview
                            articles={entries.articles}
                            totalEntries={entries.totalArticles}
                            preview={published}
                        />

                        {confirmation}
                    </section>
                    {published.shorts &&
                        stage.sourceType !== "youtube" &&
                        !existingFeed &&
                        !saving &&
                        youtubeSuggestion}
                </form>
            ) : web ? (
                <form
                    className="add-feed-stage web-feed-confirmation-form"
                    onSubmit={(event) => void save(event)}
                >
                    <span className="add-feed-step">
                        Step 3 of 3 · Choose and review
                    </span>
                    {errorAlert}
                    <WebFeedSetup
                        analysis={web.analysis}
                        selectedCandidateId={web.selectedCandidateId}
                        disabled={saving}
                        busyLabel="Adding web feed…"
                        onSelect={(candidateId: string | null) =>
                            setStage((current) =>
                                current.kind === "web-review"
                                    ? {
                                          ...current,
                                          selectedCandidateId: candidateId,
                                      }
                                    : current,
                            )
                        }
                        onBack={() => editAddress(stage.sourceType)}
                        confirmation={
                            selectedCandidate ? (
                                <>
                                    {!selectedCandidate.availableFields.includes(
                                        "date",
                                    ) ? (
                                        <p className="web-feed-date-fallback">
                                            These entries have no publication
                                            date. Feedfold will use the time it
                                            first discovers each one.
                                        </p>
                                    ) : null}
                                    {confirmation}
                                </>
                            ) : undefined
                        }
                    />
                </form>
            ) : stage.kind === "web-offer" ? (
                <div className="add-feed-stage">
                    <header className="add-feed-stage-heading">
                        <span className="add-feed-step">
                            Step 2 of 3 · Find the source
                        </span>
                        <h2 ref={previewHeadingRef} tabIndex={-1}>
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
                                onClick={() => editAddress(stage.sourceType)}
                            >
                                Try another address
                            </button>
                            <button
                                className="primary-button"
                                type="button"
                                onClick={() =>
                                    void analyzeWebPage(
                                        stage.sourceType,
                                        stage.webPage.pageUrl,
                                    )
                                }
                            >
                                <Globe2 aria-hidden="true" size={16} />
                                Set up web feed
                            </button>
                        </div>
                    </div>
                </div>
            ) : stage.kind === "address" && inputConfig && sourceOption ? (
                <div className="add-feed-stage">
                    <header className="add-feed-stage-heading">
                        <span className="add-feed-step">
                            Step 2 of 3 · Enter the source
                        </span>
                        <h2>{inputConfig.heading}</h2>
                        <p>{sourceOption.description}</p>
                    </header>

                    <div className="add-feed-selected-source">
                        <span
                            className="add-feed-source-mark"
                            aria-hidden="true"
                        >
                            <SelectedSourceIcon size={18} />
                        </span>
                        <span>
                            <strong>{sourceOption.label}</strong>
                            <small>{sourceOption.detail}</small>
                        </span>
                        <button
                            className="quiet-button"
                            type="button"
                            onClick={() => {
                                setStage({ kind: "source" });
                                setError(null);
                            }}
                        >
                            Change
                        </button>
                    </div>

                    <form
                        className="add-feed-address-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            try {
                                const url = feedSourceUrl(
                                    stage.sourceType,
                                    sourceInput,
                                );
                                void discover(url, stage.sourceType);
                            } catch (caught) {
                                setError(errorMessage(caught));
                            }
                        }}
                    >
                        <label className="field">
                            <span>{inputConfig.label}</span>
                            <span className="feed-source-input">
                                <input
                                    ref={addressInputRef}
                                    type="text"
                                    inputMode={
                                        stage.sourceType === "rss"
                                            ? "url"
                                            : "text"
                                    }
                                    required
                                    value={sourceInput}
                                    title={inputConfig.help}
                                    placeholder={inputConfig.placeholder}
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    spellCheck={false}
                                    aria-invalid={error ? true : undefined}
                                    aria-describedby={
                                        error
                                            ? "feed-url-help feed-discovery-error"
                                            : "feed-url-help"
                                    }
                                    onChange={(event) => {
                                        setSourceInputs((current) => ({
                                            ...current,
                                            [stage.sourceType]:
                                                event.target.value,
                                        }));
                                        setError(null);
                                    }}
                                />
                            </span>
                            <small id="feed-url-help">{inputConfig.help}</small>
                        </label>

                        {errorAlert}

                        <button
                            className="primary-button"
                            type="submit"
                            disabled={!sourceInput.trim()}
                        >
                            <Search aria-hidden="true" size={16} />
                            {inputConfig.action}
                        </button>
                    </form>
                    {stage.sourceType === "youtube" && youtubeSuggestion}
                </div>
            ) : null}
        </section>
    );
}
