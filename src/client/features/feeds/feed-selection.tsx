import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, LoaderCircle, RefreshCw } from "lucide-react";
import { lazy, useState } from "react";
import { toast } from "sonner";
import type { WebFeedSelectionInput } from "../../../shared/api/inputs";
import type { Feed } from "../../../shared/types";
import { api } from "../../api/api";
import { useLibraryEdits } from "../../library/edits";
import { DialogError } from "../../ui/dialog";
import { errorMessage } from "../../ui/error-message.js";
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
    const [choice, select] = useState<string | null>();
    const load = useQuery({
        queryKey: ["web-feed-editor", feed.id],
        queryFn: () => api.analyzeWebFeed(feed.id),
        // A page analysis costs a browser visit. Keep it until this editor closes.
        retry: false,
        staleTime: Infinity,
        gcTime: 0,
    });
    const save = useMutation({
        mutationFn: (input: WebFeedSelectionInput) =>
            edits.updateWebFeedSelection(feed.id, input),
        onSuccess: (updated) =>
            toast(`Page selection updated for ${updated.title}`),
    });
    const analysis = load.isSuccess && !load.isFetching ? load.data : undefined;
    const selectedCandidateId =
        choice === undefined
            ? (analysis?.selectedCandidateId ??
              analysis?.suggestedCandidateIds[0] ??
              null)
            : choice;
    const candidate = analysis?.candidates.find(
        (item) => item.id === selectedCandidateId,
    );
    const loading = load.isFetching;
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
                                select(undefined);
                                void load.refetch();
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
                            candidate &&
                            analysis &&
                            save.mutate(
                                {
                                    config: candidate.config,
                                    savedSelectionId: analysis.savedSelectionId,
                                },
                                { onSuccess: onClose },
                            )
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
