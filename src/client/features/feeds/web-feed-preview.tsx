import { LoaderCircle, MousePointer2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { WebFeedCandidate, WebFeedPage } from "../../../shared/types";
import {
    parseWebFeedSelectionMessage,
    webFeedHighlightMessage,
} from "../../../shared/web-feed-messages";
import { appUrl } from "../../platform/app-url";

export function WebFeedPreview({
    analysis,
    selectedCandidate,
    disabled,
    busyLabel,
    onSelect,
}: {
    analysis: WebFeedPage;
    selectedCandidate: WebFeedCandidate | null;
    disabled: boolean;
    busyLabel: string;
    onSelect: (id: string | null) => void;
}) {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const candidateIds = useMemo(
        () => new Set(analysis.candidates.map((candidate) => candidate.id)),
        [analysis.candidates],
    );
    const highlightSelection = useCallback(() => {
        iframeRef.current?.contentWindow?.postMessage(
            webFeedHighlightMessage(
                analysis.messageToken,
                selectedCandidate?.id ?? null,
            ),
            "*",
        );
    }, [analysis.messageToken, selectedCandidate?.id]);

    useEffect(() => {
        highlightSelection();
    }, [highlightSelection]);

    useEffect(() => {
        const receiveSelection = (event: MessageEvent<unknown>) => {
            if (event.source !== iframeRef.current?.contentWindow) {
                return;
            }

            const action = parseWebFeedSelectionMessage(
                event.data,
                analysis.messageToken,
                candidateIds,
            );
            if (!action || disabled) {
                return;
            }
            onSelect(action.candidateId);
        };

        window.addEventListener("message", receiveSelection);
        return () => window.removeEventListener("message", receiveSelection);
    }, [analysis.messageToken, candidateIds, disabled, onSelect]);

    return (
        <div className="web-feed-page-pane">
            <div className="web-feed-page-toolbar">
                <div>
                    <strong>Page preview</strong>
                    <span>
                        Scroll the page, then select one representative entry.
                        Page controls are disabled.
                    </span>
                </div>
                <span className="web-feed-match-count" aria-hidden="true">
                    <MousePointer2 aria-hidden="true" size={14} />
                    {selectedCandidate
                        ? `${selectedCandidate.itemCount} matched`
                        : "Select an entry"}
                </span>
            </div>
            <div
                className="web-feed-frame-wrap"
                data-disabled={disabled || undefined}
            >
                <iframe
                    ref={iframeRef}
                    key={`${analysis.snapshotId}:${analysis.messageToken}`}
                    className="web-feed-frame"
                    src={appUrl(
                        "/api/web-feed-snapshots/" +
                            `${encodeURIComponent(analysis.snapshotId)}`,
                    )}
                    title={`Select repeating items on ${analysis.title}`}
                    sandbox="allow-scripts"
                    referrerPolicy="no-referrer"
                    tabIndex={disabled ? -1 : 0}
                    onLoad={highlightSelection}
                />
                {disabled ? (
                    <div className="web-feed-frame-busy" role="status">
                        <LoaderCircle
                            className="spin"
                            aria-hidden="true"
                            size={16}
                        />
                        <span>{busyLabel}</span>
                    </div>
                ) : null}
            </div>
        </div>
    );
}
