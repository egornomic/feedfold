import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import type { BootstrapData } from "../../../shared/types";
import { youtubeQuery } from "../../api/query";
import { isDesktopApp } from "../../platform/desktop";
import { AddFeedForm } from "../feeds/add-feed-form";
import type { ReaderDataMutations } from "../reader/reader-data";
import { PageHeader } from "./shared";
import { ConnectYouTube } from "./youtube";
import "./add-feed.css";

function YouTubeSyncSuggestion({ userId }: { userId: string }) {
    const { data: status } = useQuery(youtubeQuery(userId));
    if (!status?.available || status.connected) {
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
            <ConnectYouTube userId={userId} secondary />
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
    mutations: ReaderDataMutations;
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
                youtubeSuggestion={
                    !isDesktopApp() &&
                    import.meta.env.VITE_FEEDFOLD_DEMO !== "true" && (
                        <YouTubeSyncSuggestion userId={userId} />
                    )
                }
                onSaved={(feed) => {
                    showToast(`Subscribed to ${feed.title}`);
                    onBack();
                }}
            />
        </div>
    );
}
