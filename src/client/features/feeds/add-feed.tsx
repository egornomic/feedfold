import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import type { AddFeedSourceType } from "../../../shared/app-routes";
import type { BootstrapData } from "../../../shared/types";
import { PageHeader } from "../../library/page-header";
import { ConnectYouTube } from "../youtube/connect";
import { useYouTube } from "../youtube/use-youtube";
import { AddFeedForm } from "./add-feed-form";
import "./add-feed.css";

function YouTubeSyncSuggestion() {
    const { status, connect } = useYouTube();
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
    bootstrap,
    initialSourceUrl,
    sourceType = initialSourceUrl ? "rss" : undefined,
    onSourceChange,
    onBack,
}: {
    bootstrap: BootstrapData;
    initialSourceUrl: string;
    sourceType: AddFeedSourceType | undefined;
    onSourceChange: (source?: AddFeedSourceType) => void;
    onBack: () => void;
}) {
    const [addresses, setAddresses] = useState<
        Partial<Record<AddFeedSourceType, string>>
    >({ rss: initialSourceUrl });
    const [folderId, setFolderId] = useState<number | null>(null);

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
                key={`${sourceType ?? "choose"}:${initialSourceUrl}`}
                sourceType={sourceType}
                onSourceChange={onSourceChange}
                address={sourceType ? (addresses[sourceType] ?? "") : ""}
                onAddressChange={(type, address) =>
                    setAddresses((current) => ({ ...current, [type]: address }))
                }
                folderId={folderId}
                onFolderChange={setFolderId}
                feeds={bootstrap.feeds}
                folders={bootstrap.folders}
                initialSourceUrl={initialSourceUrl}
                onExit={onBack}
                youtubeSuggestion={<YouTubeSyncSuggestion />}
            />
        </div>
    );
}
