import { useMutation } from "@tanstack/react-query";
import {
    AlertTriangle,
    ArrowLeft,
    Check,
    CheckCircle2,
    LoaderCircle,
    Plus,
} from "lucide-react";
import {
    type FormEvent,
    type ReactNode,
    useLayoutEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
} from "react";
import { toast } from "sonner";
import type { FeedInput } from "../../../shared/api/inputs";
import type { WebFeedAnalysis } from "../../../shared/api/web-feeds";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import {
    feedSourceKey,
    subscriptionKey,
} from "../../../shared/feed-identity.js";
import { MAX_FEED_TITLE_LENGTH } from "../../../shared/feed-options";
import {
    type FeedPreview,
    INITIAL_ARTICLE_LIMIT,
} from "../../../shared/feed-preview";
import type { Feed, Folder } from "../../../shared/types";
import { applyXPostOptions, DEFAULT_X_POSTS } from "../../../shared/x";
import { useLibraryEdits } from "../../library/edits";
import { folderOptions } from "../../library/folders";
import { DropdownSelect } from "../../ui/dropdown";
import { errorMessage } from "../../ui/error-message.js";
import { ShortsChoice, XPostChoices } from "./feed-choices";
import { FeedEntriesPreview, FeedLink } from "./feed-entries-preview";
import { feedHost } from "./feed-format";
import { publishedSubscription, suggestedFeedTitle } from "./feed-source";
import { feedSources } from "./feed-source-options";
import { WebFeedSetup } from "./web-feed-setup";

export function FeedDiscoveryError({ message }: { message: string }) {
    return (
        <div
            id="feed-discovery-error"
            className="inline-error feed-discovery-error with-inline-icon"
            role="alert"
        >
            <AlertTriangle aria-hidden="true" size={17} />
            <span>{message}</span>
        </div>
    );
}

function FeedConfirmationBar({
    addLabel,
    title,
    folderId,
    folders,
    saving,
    existingFeed,
    onExit,
    onTitleChange,
    onFolderChange,
}: {
    addLabel: string;
    title: string;
    folderId: number | null;
    folders: Folder[];
    saving: boolean;
    existingFeed: Feed | undefined;
    onExit: () => void;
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
                        maxLength={MAX_FEED_TITLE_LENGTH}
                        disabled={disabled}
                        onChange={(event) => onTitleChange(event.target.value)}
                    />
                </label>
                <div className="field">
                    <span>Folder</span>
                    <DropdownSelect
                        ariaLabel="Folder"
                        value={folderId}
                        disabled={disabled}
                        options={folderOptions(folders, "No folder")}
                        onChange={onFolderChange}
                    />
                </div>
            </div>
            <div className="feed-confirmation-actions">
                <button
                    className="secondary-button"
                    type="button"
                    onClick={onExit}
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

export type FeedReview =
    | { kind: "published"; preview: FeedPreview }
    | { kind: "web"; analysis: WebFeedAnalysis };

export interface SubscriptionProps {
    feeds: Feed[];
    folders: Folder[];
    folderId: number | null;
    onFolderChange: (folderId: number | null) => void;
    youtubeSuggestion: ReactNode;
    onExit: () => void;
}

function publishedPresentation(
    preview: FeedPreview,
    sourceType: AddFeedSourceType,
) {
    if (preview.shorts) {
        return {
            source: feedSources.youtube,
            title: "Review channel",
            description: `Your feed starts with up to ${INITIAL_ARTICLE_LIMIT} recent videos.`,
        };
    }
    return {
        source: preview.xExtras ? feedSources.x : feedSources[sourceType],
        title: "This feed is ready",
        description: preview.xExtras
            ? `Start with up to ${INITIAL_ARTICLE_LIMIT} matching posts, plus earlier posts in those threads.`
            : "Check the recent entries, then choose its name and folder.",
    };
}

export function AddFeedReview({
    review,
    feeds,
    folders,
    folderId,
    onFolderChange,
    sourceType,
    youtubeSuggestion,
    onBack,
    onExit,
}: SubscriptionProps & {
    review: FeedReview;
    sourceType: AddFeedSourceType;
    onBack: () => void;
}) {
    const edits = useLibraryEdits();
    const published = review.kind === "published" ? review.preview : null;
    const web = review.kind === "web" ? review.analysis : null;
    const presentation =
        published && publishedPresentation(published, sourceType);
    const [title, setTitle] = useState(() =>
        suggestedFeedTitle(
            review.kind === "published"
                ? review.preview.title
                : review.analysis.title,
        ),
    );
    const [xPosts, setXPosts] = useReducer(applyXPostOptions, DEFAULT_X_POSTS);
    const [includeShorts, setIncludeShorts] = useState(false);
    const [selectedCandidateId, selectCandidate] = useState(
        web?.selectedCandidateId ?? null,
    );
    const selectedCandidate = web?.candidates.find(
        (candidate) => candidate.id === selectedCandidateId,
    );
    const headingRef = useRef<HTMLHeadingElement>(null);
    useLayoutEffect(() => {
        headingRef.current?.focus();
    }, []);
    const subscribe = useMutation({
        mutationFn: edits.createFeed,
        onSuccess: (feed) => toast(`Subscribed to ${feed.title}`),
    });
    const saving = subscribe.isPending;
    const selection = published
        ? feedSourceKey(published.feedUrl)
        : selectedCandidate?.id;
    const existingFeed = useMemo(
        () =>
            selection && !saving
                ? feeds.find((feed) => subscriptionKey(feed) === selection)
                : undefined,
        [feeds, selection, saving],
    );

    function save(event: FormEvent) {
        event.preventDefault();
        if (existingFeed) {
            return;
        }
        let input: FeedInput;
        if (published) {
            input = {
                ...publishedSubscription(
                    { ...published, title: title.trim() || published.title },
                    { xPosts, includeShorts },
                ),
                folderId,
            };
        } else if (web && selectedCandidate) {
            const { config } = selectedCandidate;
            input = {
                sourceKind: "web",
                webConfig: config,
                title: suggestedFeedTitle(
                    title.trim() || web.title || config.pageUrl,
                ),
                feedUrl: config.pageUrl,
                siteUrl: config.pageUrl,
                folderId,
            };
        } else {
            return;
        }
        // The reader can navigate away while the subscription saves.
        // A per-call callback runs only while this form is mounted.
        subscribe.mutate(input, { onSuccess: onExit });
    }
    const errorAlert = subscribe.error && (
        <FeedDiscoveryError
            message={`Could not add this feed. ${errorMessage(subscribe.error)}`}
        />
    );
    const confirmation = (
        <FeedConfirmationBar
            addLabel={presentation?.source.add ?? "Add web feed"}
            title={title}
            folderId={folderId}
            folders={folders}
            saving={saving}
            existingFeed={existingFeed}
            onExit={onExit}
            onTitleChange={setTitle}
            onFolderChange={onFolderChange}
        />
    );

    if (published && presentation) {
        const SelectedSourceIcon = presentation.source.icon;
        return (
            <form className="add-feed-stage" aria-busy={saving} onSubmit={save}>
                <header className="add-feed-stage-heading add-feed-review-heading">
                    <div>
                        <span className="add-feed-step">
                            Step 3 of 3 · Review and add
                        </span>
                        <h2 ref={headingRef} tabIndex={-1}>
                            {presentation.title}
                        </h2>
                        <p>{presentation.description}</p>
                    </div>
                    <button
                        className="quiet-button"
                        type="button"
                        onClick={onBack}
                        disabled={saving}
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
                            <h3 id="feed-preview-heading">{published.title}</h3>
                            <div className="feed-preview-links">
                                {published.siteUrl ? (
                                    <FeedLink href={published.siteUrl}>
                                        {feedHost(published.siteUrl)}
                                    </FeedLink>
                                ) : (
                                    <span>{feedHost(published.feedUrl)}</span>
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
                        preview={published}
                        choices={existingFeed ?? { xPosts, includeShorts }}
                    />

                    {confirmation}
                </section>
                {published.shorts &&
                    sourceType !== "youtube" &&
                    !existingFeed &&
                    !saving &&
                    youtubeSuggestion}
            </form>
        );
    }
    return (
        web && (
            <form
                className="add-feed-stage web-feed-confirmation-form"
                aria-busy={saving}
                onSubmit={save}
            >
                <span className="add-feed-step">
                    Step 3 of 3 · Choose and review
                </span>
                {errorAlert}
                <WebFeedSetup
                    analysis={web}
                    selectedCandidateId={selectedCandidateId}
                    disabled={saving}
                    busyLabel="Adding web feed…"
                    onSelect={selectCandidate}
                    onBack={onBack}
                    confirmation={
                        selectedCandidate ? (
                            <>
                                {!selectedCandidate.availableFields.includes(
                                    "date",
                                ) ? (
                                    <p className="web-feed-date-fallback">
                                        These entries have no publication date.
                                        Feedfold will use the time it first
                                        discovers each one.
                                    </p>
                                ) : null}
                                {confirmation}
                            </>
                        ) : undefined
                    }
                />
            </form>
        )
    );
}
