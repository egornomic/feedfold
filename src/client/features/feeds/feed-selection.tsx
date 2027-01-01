import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, Check, LoaderCircle, RefreshCw } from "lucide-react";
import { lazy, useEffect, useState } from "react";
import { toast } from "sonner";
import type { Feed, WebFeedConfig } from "../../../shared/types";
import { api } from "../../api/api";
import { errorMessage } from "../../api/api-contract";
import { useLibraryEdits } from "../../library/edits";
import { DialogError } from "../../ui/dialog";
import { FeedPreviewSkeleton } from "./feed-entries-preview";

const WebFeedSetup = lazy(async () => ({
    default: (await import("./web-feed-setup")).WebFeedSetup,
}));
export function WebFeedSelectionPanel({
    feed,
    onClose,
}: {
    feed: Feed;
    onClose: () => void;
}) {
    const edits = useLibraryEdits();
    const [selectedCandidateId, select] = useState<string | null>(null);
    const load = useMutation({
        mutationFn: () => api.analyzeWebFeed(feed.id),
        onSuccess: (analysis) => {
            select(
                analysis.selectedCandidateId ??
                    analysis.suggestedCandidateIds[0] ??
                    null,
            );
        },
    });
    const save = useMutation({
        mutationFn: (config: WebFeedConfig) =>
            edits.updateWebFeedSelection(feed.id, config),
        onSuccess: (updated) => {
            toast(`Page selection updated for ${updated.title}`);
            onClose();
        },
    });
    const { mutate: loadPage } = load;
    useEffect(() => {
        loadPage();
    }, [loadPage]);
    const analysis = load.data;
    const candidate = analysis?.candidates.find(
        (item) => item.id === selectedCandidateId,
    );
    const loading = load.isIdle || load.isPending;
    const saving = save.isPending;
    const error = load.error ?? save.error;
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
                            <p
                                className="web-feed-repair-notice with-inline-icon"
                                role="status"
                            >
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
                            onSelect={select}
                        />
                    </>
                ) : null}
                {error ? (
                    <>
                        <DialogError message={errorMessage(error)} />
                        <button
                            className="secondary-button"
                            type="button"
                            onClick={() => {
                                save.reset();
                                loadPage();
                            }}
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
                        disabled={!candidate || saving}
                        onClick={() =>
                            candidate && save.mutate(candidate.config)
                        }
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
