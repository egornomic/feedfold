import { ArrowLeft } from "lucide-react";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import type { BootstrapData } from "../../../shared/types";
import { PageHeader } from "../../library/page-header";
import type { LibraryMutations } from "../../library/use-library";
import { ConnectYouTube } from "../youtube/connect";
import { useYouTube } from "../youtube/use-youtube";
import { AddFeedForm } from "./add-feed-form";
import "./add-feed.css";

function YouTubeSyncSuggestion({ userId }: { userId: string }) {
    const { status, connect } = useYouTube(userId);
    if (!status.data?.available || status.data.connected) {
        return null;
    }
    return (
        <aside className="youtube-sync-suggestion">
            <div>
                <strong>Follow all your channels</strong>
                <p>
                    Sync your YouTube subscriptions daily with read-only access.
                </p>
            </div>
            <ConnectYouTube onConnect={connect} secondary />
        </aside>
    );
}

export default function AddFeedPage({
    userId,
    bootstrap,
    initialSourceUrl,
    initialSourceType,
    mutations,
    onBack,
    showToast,
}: {
    userId: string;
    bootstrap: BootstrapData;
    initialSourceUrl: string;
    initialSourceType?: AddFeedSourceType | undefined;
    mutations: LibraryMutations;
    onBack: () => void;
    showToast: (message: string) => void;
}) {
    return (
        <div className="management-page add-feed-page">
            <PageHeader
                title="Add feed"
                actions={
                    <button
                        className="secondary-button"
                        type="button"
                        aria-label="All feeds"
                        onClick={onBack}
                    >
                        <ArrowLeft aria-hidden="true" size={16} />
                        <span className="add-feed-back-label">All feeds</span>
                    </button>
                }
            />
            <AddFeedForm
                key={`${initialSourceType ?? "choose"}:${initialSourceUrl}`}
                initialSourceType={initialSourceType}
                feeds={bootstrap.feeds}
                folders={bootstrap.folders}
                initialSourceUrl={initialSourceUrl}
                mutations={mutations}
                onCancel={onBack}
                youtubeSuggestion={<YouTubeSyncSuggestion userId={userId} />}
                onSaved={(feed) => {
                    showToast(`Subscribed to ${feed.title}`);
                    onBack();
                }}
            />
        </div>
    );
}
