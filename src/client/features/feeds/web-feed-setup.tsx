import { ArrowDown, ArrowLeft, Check, LockKeyhole } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef } from "react";
import {
    WEB_FEED_FIELDS,
    type WebFeedAnalysis,
    type WebFeedCandidate,
    type WebFeedField,
} from "../../../shared/api/web-feeds";
import { useMediaQuery } from "../../ui/use-media-query";
import { FeedEntriesPreview } from "./feed-entries-preview";
import { groupWebFeedCandidates } from "./web-feed-candidate-options";
import { WebFeedPreview } from "./web-feed-preview";
import "./web-feed-setup.css";

const WEB_FEED_FIELD_LABELS: Record<WebFeedField, string> = {
    title: "Title",
    link: "Link",
    date: "Date",
    author: "Author",
    summary: "Summary",
    image: "Image",
};

const COMPACT_WEB_FEED_QUERY = "(max-width: 620px)";

function candidateExample(candidate: WebFeedCandidate): string {
    const article = candidate.articles[0];
    return article?.title || article?.summary || "Untitled entry";
}

interface WebFeedSetupProps {
    analysis: WebFeedAnalysis;
    selectedCandidateId: string | null;
    disabled?: boolean;
    busyLabel?: string;
    confirmation?: ReactNode;
    onSelect: (candidateId: string | null) => void;
    onBack?: () => void;
}

function CandidateSuggestion({
    candidate,
    selected,
    recommended,
    disabled,
    onSelect,
}: {
    candidate: WebFeedCandidate;
    selected: boolean;
    recommended?: boolean;
    disabled: boolean;
    onSelect: () => void;
}) {
    return (
        <button
            className={`web-feed-suggestion${selected ? " is-selected" : ""}`}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={onSelect}
        >
            <span className="web-feed-suggestion-state" aria-hidden="true">
                <Check size={11} strokeWidth={2.5} />
            </span>
            <span className="web-feed-suggestion-copy">
                <span>
                    <strong>{candidate.label}</strong>
                    {recommended ? (
                        <em className="accent-badge">Recommended</em>
                    ) : null}
                </span>
                <small>
                    {candidate.itemCount}{" "}
                    {candidate.itemCount === 1 ? "item" : "items"} ·{" "}
                    {candidate.availableFields.length} of{" "}
                    {WEB_FEED_FIELDS.length} fields
                </small>
                {candidate.articles[0] ? (
                    <small>Example: {candidateExample(candidate)}</small>
                ) : null}
            </span>
        </button>
    );
}

function FieldAvailability({ candidate }: { candidate: WebFeedCandidate }) {
    const availableFields = new Set(candidate.availableFields);

    return (
        <ul
            className="web-feed-field-availability"
            aria-label="Available article fields"
        >
            {WEB_FEED_FIELDS.map((field) => {
                const available = availableFields.has(field);
                return (
                    <li
                        key={field}
                        className={`web-feed-field${available ? " is-available" : " is-missing"}`}
                    >
                        {available ? (
                            <Check aria-hidden="true" size={12} />
                        ) : (
                            <span aria-hidden="true">–</span>
                        )}
                        {WEB_FEED_FIELD_LABELS[field]}
                        <span className="sr-only">
                            {" "}
                            {available ? "available" : "not found"}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}

export function WebFeedSetup({
    analysis,
    selectedCandidateId,
    disabled = false,
    busyLabel = "Saving selection…",
    confirmation,
    onSelect,
    onBack,
}: WebFeedSetupProps) {
    const compact =
        useMediaQuery(COMPACT_WEB_FEED_QUERY) || analysis.snapshotId === null;
    const headingRef = useRef<HTMLHeadingElement>(null);
    const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
    const headingId = useId();
    const suggestionsHeadingId = useId();
    const { suggested: suggestedCandidates, other: otherCandidates } = useMemo(
        () =>
            groupWebFeedCandidates(
                analysis.candidates,
                analysis.suggestedCandidateIds,
            ),
        [analysis.candidates, analysis.suggestedCandidateIds],
    );
    const selectedCandidate =
        analysis.candidates.find(
            (candidate) => candidate.id === selectedCandidateId,
        ) ?? null;

    useEffect(() => {
        const frame = window.requestAnimationFrame(() =>
            headingRef.current?.focus({ preventScroll: true }),
        );
        return () => window.cancelAnimationFrame(frame);
    }, []);

    const matchAnnouncement = selectedCandidate
        ? `${selectedCandidate.itemCount} matching ` +
          `${selectedCandidate.itemCount === 1 ? "item is" : "items are"}` +
          (compact ? " selected." : " highlighted.")
        : "No group is selected.";
    const suggestions = suggestedCandidates.map((candidate, index) => (
        <CandidateSuggestion
            key={candidate.id}
            candidate={candidate}
            selected={candidate.id === selectedCandidate?.id}
            recommended={index === 0}
            disabled={disabled}
            onSelect={() => onSelect(candidate.id)}
        />
    ));
    const compactGroups = (
        <>
            {suggestedCandidates.length > 0 ? (
                <section
                    className="web-feed-compact-group"
                    aria-labelledby={`${suggestionsHeadingId}-suggested`}
                >
                    <h5 id={`${suggestionsHeadingId}-suggested`}>Suggested</h5>
                    {suggestions}
                </section>
            ) : null}
            {otherCandidates.length > 0 ? (
                <details
                    className="web-feed-other-groups"
                    open={suggestedCandidates.length === 0}
                >
                    <summary>
                        {suggestedCandidates.length > 0
                            ? "Other groups"
                            : "Groups found"}{" "}
                        ({otherCandidates.length})
                    </summary>
                    <div className="web-feed-compact-group">
                        {otherCandidates.map((candidate) => (
                            <CandidateSuggestion
                                key={candidate.id}
                                candidate={candidate}
                                selected={
                                    candidate.id === selectedCandidate?.id
                                }
                                disabled={disabled}
                                onSelect={() => onSelect(candidate.id)}
                            />
                        ))}
                    </div>
                </details>
            ) : null}
        </>
    );

    return (
        <section
            className="web-feed-setup"
            aria-labelledby={headingId}
            aria-busy={disabled}
        >
            <header className="web-feed-setup-heading">
                {onBack ? (
                    <button
                        className="icon-button web-feed-back-button"
                        type="button"
                        disabled={disabled}
                        onClick={onBack}
                        aria-label="Back to website address"
                    >
                        <ArrowLeft aria-hidden="true" size={18} />
                    </button>
                ) : null}
                <div className="web-feed-setup-title">
                    <h3 ref={headingRef} id={headingId} tabIndex={-1}>
                        Choose which entries to follow
                    </h3>
                    <p>
                        {compact
                            ? "Choose an entry group found on " +
                              `${analysis.title}` +
                              ", then review its recent entries."
                            : "Choose a suggested group, or select one " +
                              `representative entry on ${analysis.title}.`}
                    </p>
                </div>
                <span
                    className="accent-badge web-feed-selection-badge"
                    aria-live="polite"
                >
                    {selectedCandidate ? (
                        <Check aria-hidden="true" size={13} />
                    ) : (
                        <LockKeyhole aria-hidden="true" size={13} />
                    )}
                    {selectedCandidate
                        ? `${selectedCandidate.itemCount} selected`
                        : "Choose entries"}
                </span>
            </header>

            {compact ? (
                <fieldset className="web-feed-compact-picker">
                    <legend className="sr-only">Entry groups found</legend>
                    {selectedCandidate ? (
                        <>
                            <div className="web-feed-compact-selected">
                                <span aria-hidden="true">
                                    <Check size={13} strokeWidth={2.5} />
                                </span>
                                <div>
                                    <strong>{selectedCandidate.label}</strong>
                                    <small>
                                        {selectedCandidate.itemCount} entries
                                        selected · Example:{" "}
                                        {candidateExample(selectedCandidate)}
                                    </small>
                                </div>
                            </div>
                            <details
                                key={selectedCandidate.id}
                                className="web-feed-change-groups"
                            >
                                <summary>Choose a different group</summary>
                                {compactGroups}
                            </details>
                        </>
                    ) : (
                        <>
                            <div className="web-feed-suggestions-heading">
                                <h4>Entry groups found</h4>
                                <p>
                                    Choose one group. An example from each group
                                    is shown below its name.
                                </p>
                            </div>
                            {compactGroups}
                        </>
                    )}
                </fieldset>
            ) : (
                <div className="web-feed-workspace">
                    <WebFeedPreview
                        analysis={analysis}
                        selectedCandidate={selectedCandidate}
                        disabled={disabled}
                        busyLabel={busyLabel}
                        onSelect={onSelect}
                    />
                    <aside
                        className="web-feed-suggestions"
                        aria-labelledby={suggestionsHeadingId}
                    >
                        <div className="web-feed-suggestions-heading">
                            <h4 id={suggestionsHeadingId}>
                                Suggested entry groups
                            </h4>
                            <p>
                                Choose the group that should become this feed.
                            </p>
                        </div>
                        {suggestedCandidates.length > 0 ? (
                            <div className="web-feed-suggestion-list">
                                {suggestions}
                            </div>
                        ) : (
                            <div
                                className="web-feed-suggestions-empty"
                                role="status"
                            >
                                <p>
                                    {analysis.candidates.length > 0
                                        ? "No group could be recommended. " +
                                          "Select one representative entry " +
                                          "in the page preview."
                                        : "This page has no repeated entry " +
                                          "groups that feedfold can follow."}
                                </p>
                                {analysis.candidates.length === 0 && onBack ? (
                                    <button
                                        className="secondary-button"
                                        type="button"
                                        onClick={onBack}
                                    >
                                        Choose another page
                                    </button>
                                ) : null}
                            </div>
                        )}
                        {selectedCandidate ? (
                            <div className="web-feed-review-selection">
                                <button
                                    className="primary-button"
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => {
                                        const heading =
                                            reviewHeadingRef.current;
                                        if (!heading) {
                                            return;
                                        }
                                        heading.focus({ preventScroll: true });
                                        heading.scrollIntoView({
                                            behavior: window.matchMedia(
                                                "(prefers-reduced-motion: reduce)",
                                            ).matches
                                                ? "auto"
                                                : "smooth",
                                            block: "start",
                                        });
                                    }}
                                >
                                    Review selected entries
                                    <ArrowDown aria-hidden="true" size={15} />
                                </button>
                            </div>
                        ) : null}
                    </aside>
                </div>
            )}

            <p
                className="sr-only"
                role="status"
                aria-live="polite"
                aria-atomic="true"
            >
                {matchAnnouncement}
            </p>

            {selectedCandidate ? (
                <section
                    className="web-feed-selected-preview"
                    aria-labelledby={`${headingId}-preview`}
                >
                    <div className="web-feed-preview-heading">
                        <div>
                            <h4
                                ref={reviewHeadingRef}
                                id={`${headingId}-preview`}
                                tabIndex={-1}
                            >
                                Review this entry group
                            </h4>
                            <p>
                                These are the entries Feedfold will follow from
                                this page.
                            </p>
                        </div>
                        <FieldAvailability candidate={selectedCandidate} />
                    </div>
                    <FeedEntriesPreview candidate={selectedCandidate} />
                </section>
            ) : null}

            {confirmation ? (
                <div className="web-feed-confirmation-slot">{confirmation}</div>
            ) : null}
        </section>
    );
}
